//! First-administrator setup codes.

use subtle::ConstantTimeEq;

/// Crockford's base32 digits, the alphabet a setup code is written in.
const DIGITS: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// How many digits a setup code holds, written in two groups of four.
const LENGTH: usize = 8;

/// Serializes setup code checks across the process, so the delay a wrong code draws
/// limits guessing however many requests arrive at once.
pub(crate) static SETUP_CHECKS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// A code admitting first-administrator setup from another machine, written `XXXX-XXXX`.
///
/// Parsing reads a code the way Crockford's base32 does, ignoring case, dashes and
/// spaces and reading `O` as `0` and `I` or `L` as `1`, so a code retyped from another
/// screen still matches.
#[derive(Clone)]
pub struct SetupCode([u8; LENGTH]);

impl SetupCode {
    /// Parse a code, `None` unless it holds exactly eight digits.
    pub fn parse(text: &str) -> Option<Self> {
        let mut digits = [0; LENGTH];
        let mut count = 0;
        for character in text.chars() {
            if character == '-' || character.is_whitespace() {
                continue;
            }

            let digit = match character.to_ascii_uppercase() {
                'O' => '0',
                'I' | 'L' => '1',
                other => other,
            };
            let digit = u8::try_from(digit)
                .ok()
                .filter(|digit| DIGITS.contains(digit))?;
            *digits.get_mut(count)? = digit;
            count += 1;
        }

        (count == LENGTH).then_some(Self(digits))
    }

    /// Whether `given` writes this code, compared in constant time.
    pub fn matches(&self, given: &str) -> bool {
        Self::parse(given).is_some_and(|given| bool::from(self.0.ct_eq(&given.0)))
    }
}

#[cfg(test)]
mod tests {
    use super::SetupCode;

    #[test]
    fn codes_match_however_they_are_written() {
        let code = SetupCode::parse("K7QM-2X9T").unwrap();
        for written in ["K7QM-2X9T", "k7qm2x9t", " k7qm 2x9t ", "K7QM-2X9T\n"] {
            assert!(code.matches(written), "{written:?}");
        }

        let code = SetupCode::parse("0011-ABCD").unwrap();
        assert!(code.matches("OoIL-abcd"));
    }

    #[test]
    fn other_codes_and_malformed_text_do_not_match() {
        let code = SetupCode::parse("K7QM-2X9T").unwrap();
        for written in [
            "K7QM-2X9V",
            "K7QM-2X9",
            "K7QM-2X9TT",
            "K7QM-2X9U",
            "",
            "K7QM-2X9é",
        ] {
            assert!(!code.matches(written), "{written:?}");
        }
    }
}
