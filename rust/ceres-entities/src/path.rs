//! Paths from a record field into the JSON value it holds.
//!
//! A path names object keys and array positions after its field: `data.depth`,
//! `data.samples[0]` or `data['odd key']`. Conditions and output projections read the
//! same grammar, so a path that selects a column also filters on it.

use serde_json::Value;

/// One step from a JSON value into a member of it.
#[derive(Clone, Debug, PartialEq)]
pub enum PathStep {
    /// An object member by key.
    Key(String),
    /// An array element by position, from zero.
    Index(usize),
}

impl PathStep {
    /// Parse the steps that follow a field name: `.depth`, `[0]` or `['odd key']`.
    pub fn parse_all(mut text: &str) -> Result<Vec<Self>, String> {
        let mut steps = Vec::new();
        while !text.is_empty() {
            if let Some(after) = text.strip_prefix('.') {
                let (key, rest) = split_field_name(after)
                    .ok_or_else(|| "a `.` must be followed by a field name".to_string())?;
                steps.push(Self::Key(key.to_string()));
                text = rest;
            } else if let Some(after) = text.strip_prefix('[') {
                let (step, rest) = Self::bracketed(after)?;
                steps.push(step);
                text = rest;
            } else {
                return Err(format!("unexpected {text:?} in a field path"));
            }
        }

        Ok(steps)
    }

    /// The value the steps reach inside `value`.
    pub fn walk<'a>(steps: &[Self], value: &'a Value) -> Option<&'a Value> {
        steps.iter().try_fold(value, |value, step| match step {
            Self::Key(key) => value.as_object()?.get(key),
            Self::Index(index) => value.as_array()?.get(*index),
        })
    }

    /// Append the steps as they are written, plain keys after a dot and the rest quoted.
    pub fn write_all(steps: &[Self], text: &mut String) {
        for step in steps {
            match step {
                Self::Key(key)
                    if split_field_name(key).is_some_and(|(_, rest)| rest.is_empty()) =>
                {
                    text.push('.');
                    text.push_str(key);
                }
                Self::Key(key) => {
                    let escaped = key.replace('\\', "\\\\").replace('\'', "\\'");
                    text.push_str(&format!("['{escaped}']"));
                }
                Self::Index(index) => text.push_str(&format!("[{index}]")),
            }
        }
    }

    /// A bracketed step after its `[`: a position or a single-quoted key.
    fn bracketed(text: &str) -> Result<(Self, &str), String> {
        if let Some(quoted) = text.strip_prefix('\'') {
            let mut key = String::new();
            let mut characters = quoted.char_indices();
            while let Some((index, character)) = characters.next() {
                match character {
                    '\\' => match characters.next() {
                        Some((_, escaped @ ('\'' | '\\'))) => key.push(escaped),
                        _ => return Err("only `\\'` and `\\\\` escape inside a quoted key".into()),
                    },
                    '\'' => {
                        let rest = quoted[index + 1..]
                            .strip_prefix(']')
                            .ok_or_else(|| "a quoted key must be followed by `]`".to_string())?;
                        // The SQLite path form quotes keys with double quotes and has no
                        // escape for one inside.
                        if key.contains('"') {
                            return Err("a key cannot hold a double quote".into());
                        }

                        return Ok((Self::Key(key), rest));
                    }
                    other => key.push(other),
                }
            }

            return Err("a quoted key is missing its closing quote".into());
        }

        let end = text
            .find(']')
            .ok_or_else(|| "a `[` is missing its `]`".to_string())?;
        let index = text[..end]
            .parse()
            .map_err(|_| format!("{:?} is not an array position", &text[..end]))?;
        Ok((Self::Index(index), &text[end + 1..]))
    }
}

/// Split a leading field name, letters, digits, underscores and hyphens, from the rest.
pub fn split_field_name(text: &str) -> Option<(&str, &str)> {
    let end = text
        .find(|character: char| {
            !(character.is_ascii_alphanumeric() || character == '_' || character == '-')
        })
        .unwrap_or(text.len());
    (end > 0).then(|| text.split_at(end))
}

/// The value a written field reaches in a record's wire object: a top-level key, or a
/// path into one such as `data.depth`. A field naming nothing reaches `None`.
pub(crate) fn reach_field<'a>(
    object: &'a serde_json::Map<String, Value>,
    field: &str,
) -> Option<&'a Value> {
    if let Some(value) = object.get(field) {
        return Some(value);
    }

    let (name, rest) = split_field_name(field)?;
    let steps = PathStep::parse_all(rest).ok()?;
    PathStep::walk(&steps, object.get(name)?)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn steps_parse_walk_and_write_back() {
        let steps = PathStep::parse_all(".samples[1]['odd key'].x-y").unwrap();
        assert_eq!(
            steps,
            [
                PathStep::Key("samples".into()),
                PathStep::Index(1),
                PathStep::Key("odd key".into()),
                PathStep::Key("x-y".into()),
            ]
        );

        let value = json!({"samples": [0, {"odd key": {"x-y": 7}}]});
        assert_eq!(PathStep::walk(&steps, &value), Some(&json!(7)));

        let mut text = String::from("data");
        PathStep::write_all(&steps, &mut text);
        assert_eq!(text, "data.samples[1]['odd key'].x-y");
    }

    #[test]
    fn a_field_reaches_top_level_keys_and_paths() {
        let object = json!({"type": "reading", "data": {"depth": 3, "tags": ["a"]}});
        let object = object.as_object().unwrap();
        assert_eq!(reach_field(object, "type"), Some(&json!("reading")));
        assert_eq!(reach_field(object, "data.depth"), Some(&json!(3)));
        assert_eq!(reach_field(object, "data.tags[0]"), Some(&json!("a")));
        assert_eq!(reach_field(object, "data.missing"), None);
        assert_eq!(reach_field(object, "data.tags[x"), None);
    }
}
