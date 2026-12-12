use crate::DomainError;
use rust_decimal::Decimal;
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct AggregateVersion(i64);

impl AggregateVersion {
    pub const INITIAL: Self = Self(0);

    pub const fn new(value: i64) -> Result<Self, DomainError> {
        if value >= 0 {
            Ok(Self(value))
        } else {
            Err(DomainError::InvalidAggregateVersion)
        }
    }

    pub const fn get(self) -> i64 {
        self.0
    }

    pub fn next(self) -> Result<Self, DomainError> {
        self.0
            .checked_add(1)
            .map(Self)
            .ok_or(DomainError::AggregateVersionExhausted)
    }
}

/// A currency code with ISO 4217 syntax. Acceptance of particular currencies
/// and rounding policies belongs to the calling domain.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Currency([u8; 3]);

impl Currency {
    pub fn new(code: &str) -> Result<Self, DomainError> {
        let bytes: [u8; 3] = code
            .as_bytes()
            .try_into()
            .map_err(|_| DomainError::InvalidCurrency)?;
        if !bytes.iter().all(u8::is_ascii_uppercase) {
            return Err(DomainError::InvalidCurrency);
        }
        Ok(Self(bytes))
    }

    pub fn as_str(&self) -> &str {
        std::str::from_utf8(&self.0).expect("currency bytes are validated ASCII")
    }
}

impl fmt::Display for Currency {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Money {
    amount: Decimal,
    currency: Currency,
}

impl Money {
    pub const fn new(amount: Decimal, currency: Currency) -> Self {
        Self { amount, currency }
    }

    pub const fn amount(self) -> Decimal {
        self.amount
    }

    pub const fn currency(self) -> Currency {
        self.currency
    }

    pub fn checked_add(self, other: Self) -> Result<Self, DomainError> {
        if self.currency != other.currency {
            return Err(DomainError::CurrencyMismatch);
        }
        let amount = self
            .amount
            .checked_add(other.amount)
            .ok_or(DomainError::AmountOverflow)?;
        Ok(Self::new(amount, self.currency))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aggregate_versions_are_checked() {
        assert_eq!(AggregateVersion::INITIAL.next().unwrap().get(), 1);
        assert!(AggregateVersion::new(-1).is_err());
        assert_eq!(
            AggregateVersion::new(i64::MAX).unwrap().next(),
            Err(DomainError::AggregateVersionExhausted)
        );
    }

    #[test]
    fn money_uses_exact_decimals_and_enforces_currency() {
        let usd = Currency::new("USD").unwrap();
        let vnd = Currency::new("VND").unwrap();
        let subtotal = Money::new(Decimal::new(101, 2), usd);
        let tax = Money::new(Decimal::new(3, 2), usd);
        assert_eq!(
            subtotal.checked_add(tax).unwrap().amount(),
            Decimal::new(104, 2)
        );
        assert_eq!(
            subtotal.checked_add(Money::new(Decimal::ONE, vnd)),
            Err(DomainError::CurrencyMismatch)
        );
        assert!(Currency::new("usd").is_err());
        assert!(Currency::new("ẞSD").is_err());
    }
}
