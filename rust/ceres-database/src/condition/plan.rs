//! A condition split for the query that runs it.
//!
//! An index seek, a branch expansion, a subsample and the hourly rollup each read the
//! address and the time window rather than a whole tree. Those come out of the tree's
//! top-level `and` here, and the rest stays a condition. The plan admits exactly the
//! records the condition does.

use ceres_entities::{FieldFamily, FilterField};
use chrono::{Duration, NaiveDateTime};

use super::{Comparison, Condition, Criterion, Evaluation, Operand, Selector, Subject};
use crate::selector::AddressSelector;

/// A condition split into the address and time window a query reads directly, and the
/// rest it filters by.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct ConditionPlan {
    /// The address column and the selector every admitted record's address matches.
    address: Option<(&'static FilterField, Selector)>,
    /// The timestamp column the window bounds.
    timestamp: Option<&'static FilterField>,
    /// The earliest timestamp admitted.
    pub(crate) start: Option<NaiveDateTime>,
    /// The first timestamp past every admitted one.
    pub(crate) end: Option<NaiveDateTime>,
    /// Everything else every admitted record satisfies.
    pub(crate) rest: Vec<Condition>,
    /// The parts contradict each other, so the condition admits nothing.
    pub(crate) impossible: bool,
}

impl Condition {
    /// Split the condition on the query's one clock.
    ///
    /// The first address part names the selector and later ones stay in the rest, which
    /// keeps the meaning since every part must hold. Time bounds narrow to the tightest
    /// pair, and an `or` of equalities on one column becomes a list.
    pub(crate) fn plan(&self, evaluation: Evaluation<'_>) -> ConditionPlan {
        let mut parts = Vec::new();
        conjuncts(self, &mut parts);

        let mut plan = ConditionPlan::default();
        for part in parts {
            let part = merged(part);
            if let Some((field, start, end)) = time_range(&part, evaluation.now) {
                plan.timestamp = Some(field);
                plan.narrow(start, end);
                continue;
            }

            if plan.address.is_none()
                && let Some(address) = address_selector(&part)
            {
                plan.address = Some(address);
                continue;
            }

            if part == Condition::Or(Vec::new()) {
                plan.impossible = true;
            }

            plan.rest.push(part);
        }

        if let (Some(start), Some(end)) = (plan.start, plan.end)
            && start >= end
        {
            plan.impossible = true;
        }

        plan
    }
}

impl ConditionPlan {
    fn narrow(&mut self, start: Option<NaiveDateTime>, end: Option<NaiveDateTime>) {
        if let Some(start) = start {
            self.start = Some(self.start.map_or(start, |current| current.max(start)));
        }

        if let Some(end) = end {
            self.end = Some(self.end.map_or(end, |current| current.min(end)));
        }
    }

    /// The selector every admitted record's address matches.
    pub(crate) fn address_selector(&self) -> Option<&AddressSelector> {
        self.address
            .as_ref()
            .map(|(_, selector)| &selector.selector)
    }

    /// The written selector every admitted record's address matches.
    pub(crate) fn address_text(&self) -> Option<&str> {
        self.address
            .as_ref()
            .map(|(_, selector)| selector.text.as_str())
    }

    /// The plan as one condition again, with the address and window as plain column
    /// conditions.
    pub(crate) fn condition(&self) -> Condition {
        if self.impossible {
            return Condition::Or(Vec::new());
        }

        let mut parts = Vec::new();
        if let Some((field, selector)) = &self.address {
            parts.push(Condition::Field(
                Subject::Column(field),
                Criterion::Compare(Comparison::Equal, Operand::Selector(selector.clone())),
            ));
        }

        if let Some(field) = self.timestamp {
            let bounds = [
                (self.start, Comparison::GreaterOrEqual),
                (self.end, Comparison::Less),
            ];
            for (bound, comparison) in bounds {
                if let Some(time) = bound {
                    parts.push(Condition::Field(
                        Subject::Column(field),
                        Criterion::Compare(comparison, Operand::Time(time)),
                    ));
                }
            }
        }

        parts.extend(self.rest.iter().cloned());
        match <[Condition; 1]>::try_from(parts) {
            Ok([only]) => only,
            Err(parts) => Condition::And(parts),
        }
    }
}

/// The parts of a condition every one of which must hold, nested `and`s flattened.
fn conjuncts<'c>(condition: &'c Condition, parts: &mut Vec<&'c Condition>) {
    match condition {
        Condition::And(items) => {
            for item in items {
                conjuncts(item, parts);
            }
        }
        other => parts.push(other),
    }
}

/// An `or` of equalities on one column as one list, the form an `IN` serves. Anything
/// else comes back unchanged.
fn merged(part: &Condition) -> Condition {
    let Condition::Or(items) = part else {
        return part.clone();
    };

    let mut subject = None;
    let mut operands = Vec::new();
    for item in items {
        let Condition::Field(item_subject @ Subject::Column(_), criterion) = item else {
            return part.clone();
        };

        if *subject.get_or_insert(item_subject) != item_subject {
            return part.clone();
        }

        match criterion {
            Criterion::Compare(Comparison::Equal, operand) => operands.push(operand.clone()),
            Criterion::OneOf(listed) => operands.extend(listed.iter().cloned()),
            _ => return part.clone(),
        }
    }

    match subject {
        Some(subject) => Condition::Field(subject.clone(), Criterion::OneOf(operands)),
        None => part.clone(),
    }
}

/// The timestamp column and the record timestamps a part admits, as an inclusive start
/// and an exclusive end, when the part is only such a bound.
///
/// Timestamps hold whole microseconds, so `gt t` starts at the next one.
fn time_range(
    part: &Condition,
    now: NaiveDateTime,
) -> Option<(
    &'static FilterField,
    Option<NaiveDateTime>,
    Option<NaiveDateTime>,
)> {
    let Condition::Field(subject, Criterion::Compare(comparison, operand)) = part else {
        return None;
    };

    let (field, comparison, time) = match (subject, operand) {
        (Subject::Column(field), Operand::Time(time)) if field.key == "timestamp" => {
            (*field, *comparison, *time)
        }
        // An age bound is the opposite bound on the timestamp, as its SQL compiles.
        (Subject::Age(field), Operand::Duration(duration)) => {
            (*field, comparison.flipped(), now - *duration)
        }
        _ => return None,
    };

    let next = time + Duration::microseconds(1);
    let (start, end) = match comparison {
        Comparison::GreaterOrEqual => (Some(time), None),
        Comparison::Greater => (Some(next), None),
        Comparison::Less => (None, Some(time)),
        Comparison::LessOrEqual => (None, Some(next)),
        Comparison::Equal => (Some(time), Some(next)),
        Comparison::NotEqual => return None,
    };
    Some((field, start, end))
}

/// The address column and the selector an address part names, a list of selectors
/// merged into one.
fn address_selector(part: &Condition) -> Option<(&'static FilterField, Selector)> {
    let Condition::Field(Subject::Column(field), criterion) = part else {
        return None;
    };

    if field.family != FieldFamily::Address {
        return None;
    }

    let selector = match criterion {
        Criterion::Compare(Comparison::Equal, Operand::Selector(selector)) => selector.clone(),
        Criterion::OneOf(operands) if !operands.is_empty() => {
            let texts = operands
                .iter()
                .map(|operand| match operand {
                    Operand::Selector(selector) => Some(selector.text.as_str()),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()?;
            let text = texts.join("|");
            let mut selector = AddressSelector::default();
            selector.push(&text).ok()?;
            Selector { text, selector }
        }
        _ => return None,
    };
    Some((field, selector))
}
