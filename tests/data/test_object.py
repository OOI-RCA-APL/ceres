import dataclasses
from dataclasses import FrozenInstanceError, field
from typing import TYPE_CHECKING, Any, Literal, Self

import pydantic
import pytest
from pydantic import (
    ConfigDict,
    Field,
    TypeAdapter,
    ValidationError,
    field_validator,
    model_validator,
)

from ceres.__internal__.utilities.classes import (
    CachedClassProperty,
    ClassProperty,
    cached_class_property,
    class_property,
    get_declared_slots,
)
from ceres.__internal__.utilities.typing import (
    get_generic_superclass_argument,
    is_generic_alias,
    is_generic_alias_like,
)
from ceres.data import DataModel, DataObject, to_json, validate
from ceres.data.object import DataObjectAbstract, DataObjectClassInvalid, FieldsSet


@pytest.mark.parametrize("frozen", [False, True])
def test_base(frozen: bool):
    cls = DataObject.Frozen if frozen else DataObject

    assert cls.__pydantic_fields__ == {}
    assert cls.__data_object_fields__ == {}
    assert cls.__data_object_field_names__ == ()
    assert cls.__data_object_fields__ == {}

    instance = cls()
    assert instance.__data_object_fields__ == {}
    assert dataclasses.fields(instance) == ()
    assert instance.__fields_set__ == set()

    assert bool(cls.__dataclass_params__.frozen) == frozen


class Normal(DataObject):
    a: int
    b: str = "default"
    c: float = field(default=1.0)


class Slotted(DataObject, slots=True):
    a: int
    b: str = "default"
    c: float = field(default=1.0)


Object = Normal | Slotted


def test_name_module():
    assert Normal.__name__ == "Normal"
    assert Normal.__qualname__ == "Normal"
    assert Normal.__module__ == "tests.data.test_object"


@pytest.mark.parametrize("Object", [Normal, Slotted])
def test_init_fields_set(Object: type[Object]):
    instance = Object(a=10, c=2.5)

    assert set(Object.__pydantic_fields__) == {"a", "b", "c"}
    assert len(instance.__fields_set__) == 2
    assert instance.__fields_set__.mask == 0b101
    assert FieldsSet(type(instance), {"a", "c"}).mask == 0b101
    assert instance.__fields_set__ == {"a", "c"}
    assert instance.__fields_set__ is instance.__data_object_fields_set__
    assert instance.__fields_set__ is instance.__pydantic_fields_set__

    instance = Object(a=10)
    assert instance.__fields_set__ == {"a"}
    assert instance.__fields_set__.mask == 0b001


@pytest.mark.parametrize("Object", [Normal, Slotted])
def test_validate_python_fields_set(Object: type[Object]):
    instance = TypeAdapter(Object).validate_python({"a": 20, "c": 1.5})
    assert instance.__fields_set__ == {"a", "c"}


@pytest.mark.parametrize("Object", [Normal, Slotted])
def test_validate_json_fields_set(Object: type[Object]):
    instance = TypeAdapter(Object).validate_json('{"a": 15, "b": "json"}')
    assert instance.__fields_set__ == {"a", "b"}


@pytest.mark.parametrize("Object", [Normal, Slotted])
def test_set_attribute_adds_to_fields_set(Object: type[Object]):
    instance = Object(a=5)
    assert instance.__fields_set__ == {"a"}
    instance.b = "changed"
    assert instance.__fields_set__ == {"a", "b"}
    instance.c = 3
    assert instance.__fields_set__ == {"a", "b", "c"}
    instance.c = 4
    assert instance.__fields_set__ == {"a", "b", "c"}
    assert instance == Object(a=5, b="changed", c=4)


@pytest.mark.parametrize("slots", [False, True])
def test_positional_values_are_added_to_fields_set(slots: bool):
    class PositionalValues(DataObject, slots=slots):
        a: int = Field(kw_only=False)
        b: int = Field(default=0, kw_only=False)
        c: str = "default"
        d: float = field(default=1.0)

    instance = PositionalValues(10, 20, c="c")
    assert instance.__fields_set__ == {"a", "b", "c"}
    instance = PositionalValues(10)
    assert instance.__fields_set__ == {"a"}


@pytest.mark.parametrize("Object", [Normal, Slotted])
def test_can_be_pickled(Object: type[Object]):
    import pickle

    assert Object.__qualname__ == Object.__name__
    assert Object.__module__ == "tests.data.test_object"

    if Object is Slotted:
        assert Object.__data_object_defined_slots__ == ("a", "b", "c")
    else:
        assert Object.__data_object_defined_slots__ == ()

    original = Object(a=42, b="pickle")
    assert original.__data_object_fields_set__ == {"a", "b"}
    assert original.__data_object_fields_set__ == FieldsSet(Object, {"a", "b"})
    assert original.__data_object_fields_set__.mask == 0b11
    assert tuple(original.__data_object_fields__) == ("a", "b", "c")

    dumped = pickle.dumps(original)
    reconstructed = pickle.loads(dumped)
    assert type(reconstructed) is type(original)
    assert reconstructed == original
    assert original.__fields_set__ == reconstructed.__fields_set__

    assert (
        pickle.loads(pickle.dumps(original.__data_object_fields_set__))
        == original.__data_object_fields_set__
    )


def test_model_class_and_repr():
    class Values(DataObject):
        a: int
        b: str
        c: float = 1

        @field_validator("a")
        def _validate_a_is_even(cls, value: int) -> int:
            if value % 2 != 0:
                raise ValueError("a must be even")

            return value

        @model_validator(mode="after")
        def _validate_model(self) -> Any:
            if self.b == "donkey":
                raise ValueError("b cannot be 'donkey'")

            return self

    obj = Values(a=10, b="test")
    assert Values.__name__ == "Values"

    model = Values.Model(a=10, b="test")
    assert Values.Model.__name__ == "Values.Model"
    assert model.model_dump() == {"a": 10, "b": "test", "c": 1}
    assert model.model_fields_set == {"a", "b"}

    expected_object_repr = "Values(a=10, b='test', c=1)"
    expected_model_repr = "Values.Model(a=10, b='test', c=1)"

    assert repr(obj) == expected_object_repr
    assert str(obj) == expected_object_repr
    assert repr(model) == expected_model_repr

    # Ensure that the Model class is cached.
    assert Values.Model is Values.Model
    converted = obj.__data_object_to_model__()
    assert converted == model
    assert converted.model_fields_set == {"a", "b"}

    model = DataModel()
    expected_object_repr = "DataModel()"
    assert repr(model) == expected_object_repr

    with pytest.raises(ValidationError):
        Values(a=11, b="test")
    with pytest.raises(ValidationError):
        Values.Model(a=11, b="test")

    with pytest.raises(ValidationError):
        Values(a=9, b="donkey")
    with pytest.raises(ValidationError):
        Values.Model(a=9, b="donkey")


@pytest.mark.parametrize("slots", [False, True])
@pytest.mark.parametrize("kw_only", [False, True])
def test_validation_is_executed(slots: bool, kw_only: bool):
    class Values(DataObject, slots=slots, kw_only=kw_only):
        a: int
        b: str
        c: float = 1

    # Invalid input should raise ValidationError
    from pydantic import ValidationError

    with pytest.raises(ValidationError, match="missing"):
        Values()  # type: ignore
    with pytest.raises(ValidationError, match="int_parsing"):
        Values(a="not an int", b="test")  # type: ignore
    if not kw_only:
        with pytest.raises(ValidationError, match="string_type"):
            Values(10, 123)  # type: ignore


def test_private_slots():
    class PrivateSlots(DataObject, slots=True):
        a: int
        b: str
        _c: float = field(init=False)

        def __post_init__(self) -> None:
            self._c: float = 1.0

    assert PrivateSlots.__slots__ == ("a", "b", "_c")
    assert hasattr(PrivateSlots, "__data_object_fields_set__")
    assert get_declared_slots(PrivateSlots) == ["__data_object_fields_set__", "a", "b", "_c"]
    assert set(PrivateSlots.__pydantic_fields__) == {"a", "b"}
    instance = PrivateSlots(a=10, b="test")
    assert hasattr(instance, "__data_object_fields_set__")
    assert instance.__data_object_fields_set__ == {"a", "b"}
    instance.__data_object_to_model__()


@pytest.mark.parametrize("slots", [False, True])
@pytest.mark.parametrize("mode", ["keyword", "class"])
def test_frozen_class(mode: Literal["keyword", "class"], slots: bool):
    if mode == "keyword":

        class A(DataObject, slots=slots, frozen=True):
            a: int

        class B(A, slots=slots, frozen=True):
            b: int
            _c: float = field(init=False)

        assert issubclass(A, DataObject.Frozen)
    else:

        class A(DataObject.Frozen, slots=slots):
            a: int

        class B(A, slots=slots):
            b: int
            _c: float = field(init=False)

    assert issubclass(A, DataObject.Frozen)

    instance = B(a=1, b=2)
    with pytest.raises(FrozenInstanceError):
        instance.a = 0  # type: ignore
    with pytest.raises(FrozenInstanceError):
        instance.b = 0  # type: ignore

    object.__setattr__(instance, "a", 5)  # Should work fine.
    assert instance.a == 5


@pytest.mark.parametrize("frozen_base", [True])
@pytest.mark.parametrize("frozen_subclass", [True])
@pytest.mark.parametrize("slots", [False, True])
def test_inheritance(
    slots: bool,
    frozen_subclass: bool,
    frozen_base: bool,
):
    assert len(DataObject.__mro__) == 2
    assert not DataObject.__dataclass_params__.frozen

    class A(DataObject, slots=slots, frozen=frozen_base):
        a: int

    if frozen_base:
        assert issubclass(A, DataObject.Frozen)

    def make_b():
        class B(A, slots=slots, frozen=frozen_subclass):
            b: int

        return B

    B = None
    if frozen_base and not frozen_subclass:
        with pytest.raises(TypeError, match="frozen dataclass"):
            B = make_b()

    if B is None:
        return

    instance = B(a=1, b=2)
    assert instance.a == 1
    assert instance.b == 2
    assert instance.__fields_set__ == {"a", "b"}


@pytest.mark.parametrize("slots", [False, True])
@pytest.mark.parametrize(
    "class_kind",
    [
        "normal",
        "dataclass",
        "pydantic-dataclass",
        "data-object",
    ],
)
def test_class_property_and_dataclasses(
    class_kind: Literal[
        "normal",
        "dataclass",
        "pydantic-dataclass",
        "data-object",
    ],
    slots: bool,
):
    if TYPE_CHECKING:
        from dataclasses import dataclass
    else:
        if class_kind == "pydantic-dataclass":
            from pydantic.dataclasses import dataclass
        else:
            from dataclasses import dataclass

    if "dataclass" in class_kind:

        @dataclass(slots=slots)
        class Example:
            value: int

            @class_property
            @classmethod
            def upper_class_name(cls) -> list[str]:
                return [cls.__name__.upper()]

            @cached_class_property
            @classmethod
            def lower_class_name_cached(cls) -> list[str]:
                return [cls.__name__.lower()]

            division_by_zero = CachedClassProperty[Self, float](lambda cls: 1 / 0)
            division_by_zero_cached = CachedClassProperty[Self, float](
                lambda cls: cls.division_by_zero
            )

        @dataclass(slots=slots)
        class Inherited(Example):
            pass
    else:
        base: type = DataObject if class_kind == "data-object" else object

        class Example(base):  # type: ignore
            value: int

            @class_property
            @classmethod
            def upper_class_name(cls) -> list[str]:
                return [cls.__name__.upper()]

            @cached_class_property
            @classmethod
            def lower_class_name_cached(cls) -> list[str]:
                return [cls.__name__.lower()]

            division_by_zero = ClassProperty[Self, float](lambda cls: 1 / 0)
            division_by_zero_cached = CachedClassProperty[Self, float](
                lambda cls: cls.division_by_zero
            )

        class Inherited(Example):
            pass

    if class_kind != "normal":
        assert set(field.name for field in dataclasses.fields(Example)) == {"value"}
        assert set(field.name for field in dataclasses.fields(Inherited)) == {"value"}

    if class_kind in ("pydantic-dataclass", "data-object"):
        assert set(Example.__pydantic_fields__) == {"value"}  # type: ignore
        assert set(Inherited.__pydantic_fields__) == {"value"}  # type: ignore

    assert Example.upper_class_name == ["EXAMPLE"]
    assert Inherited.upper_class_name == ["INHERITED"]

    assert Example.lower_class_name_cached == ["example"]
    assert Inherited.lower_class_name_cached == ["inherited"]

    # Ensure the class property's value is recomputed every time.
    assert Example.upper_class_name is not Example.upper_class_name
    assert Example.lower_class_name_cached is Example.lower_class_name_cached

    with pytest.raises(ZeroDivisionError):
        Example.division_by_zero
    with pytest.raises(ZeroDivisionError):
        Inherited.division_by_zero
    with pytest.raises(ZeroDivisionError):
        Example.division_by_zero_cached
    with pytest.raises(ZeroDivisionError):
        Inherited.division_by_zero_cached

    # Ensure properties can be accessed from the instance as well.
    if class_kind != "normal":
        example = Example(value=0)
        inherited = Inherited(value=0)

        assert example.upper_class_name == Example.upper_class_name
        assert example.lower_class_name_cached is Example.lower_class_name_cached

        with pytest.raises(ZeroDivisionError):
            example.division_by_zero
        with pytest.raises(ZeroDivisionError):
            inherited.division_by_zero


def test_default_config():
    from ceres.data.object import _DATA_OBJECT_DEFAULT_CONFIG

    assert DataObject.__pydantic_config__ == {
        "title": "DataObject",
        **_DATA_OBJECT_DEFAULT_CONFIG,
    }


def test_config_inheritance():

    class A(DataObject, config=ConfigDict(validate_assignment=False)):
        value: int

    class B(A):
        pass

    class C(A, config=ConfigDict(validate_assignment=True)):
        pass

    class D(C):
        pass

    # These should run without error.
    a = A(value=10)
    a.value = "invalid"  # type: ignore
    b = B(value=10)
    b.value = "invalid"  # type: ignore

    # Validated assignment is enabled for C and D so this should raise a ValidationError.
    with pytest.raises(pydantic.ValidationError):
        c = C(value=10)
        c.value = "invalid"  # type: ignore
    with pytest.raises(pydantic.ValidationError):
        d = D(value=10)
        d.value = "invalid"  # type: ignore


def test_a_subclass_keeps_the_field_docstrings_of_its_bases():

    class Base[T](DataObject):
        size: int = 0
        """Size."""

        item: T | None = None
        """Item."""

    class Child(Base[str]):
        color: str = ""
        """Color."""

    descriptions = {name: field.description for name, field in Child.__pydantic_fields__.items()}

    assert descriptions == {"size": "Size.", "item": "Item.", "color": "Color."}


def test_validate_snake_or_kebab():
    class Kebab(DataObject):
        could_be_kebab: int

    expected = Kebab(could_be_kebab=5)
    assert TypeAdapter(Kebab).validate_python({"could_be_kebab": 5}) == expected
    assert TypeAdapter(Kebab).validate_python({"could-be-kebab": 5}) == expected
    with pytest.raises(ValidationError, match="unexpected"):
        assert TypeAdapter(Kebab).validate_python({"could_be-kebab": 5}) == expected


def test_to_dict():
    from ceres.data import to_dict

    class Example(DataObject):
        a: int
        b: str = "default"
        c: float = field(default=1.0)

    instance = Example(a=10, c=2.5)
    assert instance.__fields_set__ == {"a", "c"}
    assert "a" in instance.__fields_set__
    assert "b" not in instance.__fields_set__
    assert "c" in instance.__fields_set__
    assert to_dict(instance) == {"a": 10, "b": "default", "c": 2.5}
    assert to_dict(instance, exclude_unset=True) == {"a": 10, "c": 2.5}
    assert to_dict(instance, exclude={"a", "c"}) == {"b": "default"}
    assert to_dict(instance, exclude={"b"}) == {"a": 10, "c": 2.5}
    assert to_dict(instance, include={"a", "b"}) == {"a": 10, "b": "default"}
    assert to_dict(instance, include={"a", "c"}) == {"a": 10, "c": 2.5}
    assert to_dict(instance, include={"b"}) == {"b": "default"}
    assert to_dict(instance, include={"b"}, exclude={"b"}) == {}
    assert to_dict(instance, exclude={"a"}, include={"a", "b"}) == {"b": "default"}
    assert to_dict(instance, exclude={"a"}, include={"a", "c"}) == {"c": 2.5}
    assert to_dict(instance, exclude={"a"}, include={"b"}) == {"b": "default"}
    assert to_dict(instance, exclude={"a"}, exclude_unset=True) == {"c": 2.5}


def test_from_attributes():
    class A(DataObject):
        a: int
        b: int

    class C(A):
        c: int

    c = C(a=1, b=2, c=3)
    assert validate(A, c)


def test_exclude():
    class A(DataObject):
        a: int
        b: int

    assert to_json(A(a=1, b=2), exclude={"b"}) == '{"a":1}'


def test_abstract_slots():
    class Abstract(DataObject, abstract=True, slots=True):
        a: int

    assert Abstract.__data_object_defined_slots__ == ()
    assert Abstract.__data_object_required_slots__ == ("a",)

    with pytest.raises(DataObjectAbstract):
        Abstract(a=10)

    class SecondAbstract(Abstract, abstract=True, slots=True):
        b: int

    assert SecondAbstract.__data_object_defined_slots__ == ()
    assert SecondAbstract.__data_object_required_slots__ == ("a", "b")

    class ConcreteWithoutDict(SecondAbstract, slots=True):
        pass

    assert ConcreteWithoutDict.__data_object_field_names__ == ("a", "b")
    assert ConcreteWithoutDict.__data_object_defined_slots__ == ("a", "b")
    assert get_declared_slots(ConcreteWithoutDict) == ["__data_object_fields_set__", "a", "b"]

    concrete = ConcreteWithoutDict(a=10, b=20)
    assert concrete.a == 10
    assert concrete.b == 20
    with pytest.raises(AttributeError):
        concrete.c = 30  # type: ignore
    with pytest.raises(AttributeError):
        concrete.__weakref__  # type: ignore

    class ThirdAbstract(SecondAbstract, abstract=True):
        c: int

    assert ThirdAbstract.__data_object_defined_slots__ == ()
    assert ThirdAbstract.__data_object_required_slots__ == ("a", "b")

    class ConcreteWithWeakrefAndDict(ThirdAbstract, slots=True):
        pass

    assert ConcreteWithWeakrefAndDict.__data_object_field_names__ == ("a", "b", "c")
    assert ConcreteWithWeakrefAndDict.__data_object_defined_slots__ == ("a", "b", "c")
    assert get_declared_slots(ConcreteWithWeakrefAndDict) == [
        "__data_object_fields_set__",
        "a",
        "b",
        "c",
    ]
    concrete = ConcreteWithWeakrefAndDict(a=10, b=20, c=30)
    assert concrete.a == 10
    assert concrete.b == 20
    assert concrete.c == 30
    concrete.d = 40  # type: ignore  # Should work fine since this class has `__dict__`.
    concrete.__weakref__  # type: ignore # Should work fine since this class has `__weakref__`.

    with pytest.raises(DataObjectClassInvalid, match=r"missing slots for fields: \['a', 'b'\]."):

        class Bad(ThirdAbstract):
            pass


def test_iteration_and_dict_conversion():
    class Values(DataObject):
        a: int
        b: str = "default"

    values = Values(a=10)
    assert list(current for current in values) == [("a", 10), ("b", "default")]
    assert dict(values) == {"a": 10, "b": "default"}


def test_in_operator():
    class Values(DataObject):
        a: int
        b: str = "default"

    values = Values(a=10)
    assert "a" in values
    assert "b" not in values
    assert "c" not in values
    assert 5 not in values


def test_generics():
    class Base[TB](DataObject):
        value: TB

    assert Base.__data_object_fields__["value"].annotation is Base.__type_params__[0]
    assert Base[str].__data_object_fields__["value"].annotation is str
    assert Base[str] is Base[str]
    if not TYPE_CHECKING:
        assert not is_generic_alias(Base[str])
        assert is_generic_alias_like(Base[str])

    assert get_generic_superclass_argument(Base[str], Base, 0) is str

    class Inherited[TI](Base[TI]):
        pass

    assert Inherited[str].__data_object_fields__["value"].annotation is str
    assert Inherited[str].__data_object_generic_alias__ is not None
    assert get_generic_superclass_argument(Inherited[str], Inherited, 0) is str
    assert get_generic_superclass_argument(Inherited[str], Base, 0) is str

    class PartiallySpecialized(Inherited[int]):
        pass

    assert PartiallySpecialized.__data_object_generic_alias__ is None
    assert get_generic_superclass_argument(Inherited[int], Inherited, 0) is int
    assert get_generic_superclass_argument(Inherited[int], Base, 0) is int


class TestReplace:
    def test_overwrites_whatever_it_is_given(self) -> None:
        from ceres.data import replace

        class Example(DataObject):
            a: int
            b: str = "default"

        original = Example(a=1)
        assert replace(original, a=2).a == 2

        # Set or not, a field named here is overwritten, which is what separates this from
        # `defaulting`.
        assert replace(original, b="given").b == "given"

    def test_leaves_the_original_alone(self) -> None:
        from ceres.data import replace

        class Example(DataObject):
            a: int

        original = Example(a=1)
        replace(original, a=2)
        assert original.a == 1

    def test_carries_fields_it_was_not_given(self) -> None:
        from ceres.data import replace

        class Example(DataObject):
            a: int
            b: str

        assert replace(Example(a=1, b="kept"), a=2).b == "kept"

    def test_takes_values_from_an_object_or_a_mapping(self) -> None:
        from ceres.data import replace

        class Example(DataObject):
            a: int
            b: str = "default"

        original = Example(a=1)
        assert replace(original, {"a": 5}).a == 5

        # Keywords win over the object, which is what lets a caller override one field of it.
        assert replace(original, {"a": 5}, a=9).a == 9

    def test_replaces_a_native_configuration_section(self) -> None:
        from ceres.config import ServerHTTPConfig
        from ceres.data import replace

        # The sections are native objects rather than models, so they answer `__replace__`
        # through the macro that generates them rather than through pydantic.
        original = ServerHTTPConfig(port=8080, redirect=True)
        replaced = replace(original, port=9999)

        assert replaced.port == 9999
        assert replaced.redirect
        assert original.port == 8080

    def test_a_native_section_refuses_a_replacement_that_does_not_validate(self) -> None:
        from ceres.config import ServerHTTPConfig
        from ceres.data import replace

        # Rebuilt through the constructor, so the refusal lands where the change was made
        # rather than when the configuration is next used.
        with pytest.raises((OverflowError, ValueError, TypeError)):
            replace(ServerHTTPConfig(port=8080), port=-1)

        with pytest.raises(TypeError):
            replace(ServerHTTPConfig(port=8080), not_a_field=1)


class TestToItems:
    def test_yields_every_field_with_its_value(self) -> None:
        from ceres.data import to_items

        class Example(DataObject):
            a: int
            b: str = "default"

        assert dict(to_items(Example(a=1))) == {"a": 1, "b": "default"}

    def test_narrows_to_what_was_asked_for(self) -> None:
        from ceres.data import to_items

        class Example(DataObject):
            a: int
            b: str = "default"
            c: float = 1.0

        instance = Example(a=1, c=2.5)
        assert dict(to_items(instance, include={"a", "b"})) == {"a": 1, "b": "default"}
        assert dict(to_items(instance, exclude={"b"})) == {"a": 1, "c": 2.5}
        assert dict(to_items(instance, exclude_unset=True)) == {"a": 1, "c": 2.5}

    def test_skips_computed_fields_unless_asked(self) -> None:
        from ceres.data import to_items

        class Example(DataObject):
            a: int

            @property
            def doubled(self) -> int:
                return self.a * 2

        assert "doubled" not in dict(to_items(Example(a=2)))

    def test_reads_a_native_section_through_its_own_field_names(self) -> None:
        from ceres.config import ServerConfig, ServerHTTPConfig
        from ceres.data import to_items

        # Native objects name their fields through `__to_dict__` rather than pydantic, so this
        # is the path that would silently yield nothing if that were missed.
        items = dict(to_items(ServerConfig(bind="0.0.0.0", http={"port": 8080})))
        assert items["http"] == ServerHTTPConfig(port=8080)
        assert items["bind"] == "0.0.0.0"


class TestFieldsSetOn:
    def test_reports_only_what_was_given(self) -> None:
        from ceres.data import fields_set_on

        class Example(DataObject):
            a: int
            b: str = "default"

        assert fields_set_on(Example(a=1)) == {"a"}
        assert fields_set_on(Example(a=1, b="given")) == {"a", "b"}


class TestComputedFieldsOf:
    def test_finds_computed_fields_and_not_ordinary_ones(self) -> None:
        from pydantic import computed_field

        from ceres.data import computed_fields_of

        class Example(DataModel):
            a: int

            @computed_field
            @property
            def doubled(self) -> int:
                return self.a * 2

        computed = computed_fields_of(Example)
        assert "doubled" in computed
        assert "a" not in computed

    def test_answers_for_a_class_that_has_never_been_instantiated(self) -> None:
        from pydantic import computed_field

        from ceres.data import computed_fields_of

        class Example(DataModel):
            a: int = 1

            @computed_field
            @property
            def doubled(self) -> int:
                return self.a * 2

        # Asked of the class before any instance, so nothing has filled the cache on its
        # behalf and the class has to be understood on its own.
        assert "doubled" in computed_fields_of(Example)

    def test_answers_the_same_for_a_class_and_an_instance(self) -> None:
        from pydantic import computed_field

        from ceres.data import computed_fields_of

        class Example(DataModel):
            a: int = 1

            @computed_field
            @property
            def doubled(self) -> int:
                return self.a * 2

        assert set(computed_fields_of(Example)) == set(computed_fields_of(Example(a=1)))


class TestWithDefaults:
    def test_fills_only_the_fields_that_were_never_set(self) -> None:
        from typing import Annotated

        from ceres.data import WithDefaults

        class Example(DataModel):
            a: int = 0
            b: str = "unset"

        Filled = Annotated[Example, WithDefaults(b="filled")]

        # `a` was given, so it stands. `b` was not, so the default reaches it.
        result = validate(Filled, {"a": 5})
        assert result.a == 5
        assert result.b == "filled"

        assert validate(Filled, {"a": 5, "b": "given"}).b == "given"


class TestToKwargs:
    def test_positional_construction_reaches_a_validator_by_field_name(self) -> None:
        from ceres.data import to_kwargs

        seen: list[Any] = []

        # Positional construction is opt-in through `kw_only=False`, and it is the whole
        # reason this decorator exists, a validator otherwise being handed an `ArgsKwargs`
        # that carries the values without their names.
        class Example(DataObject, kw_only=False):
            a: int
            b: int = 0

            @model_validator(mode="before")
            @to_kwargs
            @classmethod
            def _record(cls, data: Any) -> Any:
                seen.append(data)
                return data

        instance = Example(1, 2)
        assert (instance.a, instance.b) == (1, 2)
        assert seen == [{"a": 1, "b": 2}]

    def test_keyword_construction_is_unaffected(self) -> None:
        from ceres.data import to_kwargs

        seen: list[Any] = []

        class Example(DataObject, kw_only=False):
            a: int
            b: int = 0

            @model_validator(mode="before")
            @to_kwargs
            @classmethod
            def _record(cls, data: Any) -> Any:
                seen.append(data)
                return data

        assert Example(a=5).a == 5
        assert seen == [{"a": 5}]
