//! Catalog value objects and validation. No SQL, storage or transport types.

use serde::{Deserialize, Serialize};
use vietstar_application::ApplicationError;
use vietstar_identity::access::Permission;

/// Images per product; the cover is the first.
pub const MAX_IMAGES_PER_PRODUCT: usize = 12;
pub const MAX_SPECIFICATIONS: usize = 40;
pub const MAX_PRICE_VND: i64 = 1_000_000_000_000;

fn invalid<T>() -> Result<T, ApplicationError> {
    Err(ApplicationError::InvalidInput)
}

/// Trims surrounding whitespace and refuses control characters other than
/// line breaks (when allowed) and anything longer than `max` characters.
fn text(raw: &str, max: usize, multiline: bool) -> Result<String, ApplicationError> {
    let value = if multiline {
        raw.replace("\r\n", "\n").trim().to_owned()
    } else {
        raw.trim().to_owned()
    };
    let control = value
        .chars()
        .any(|c| c.is_control() && !(multiline && (c == '\n' || c == '\t')));
    if control || value.chars().count() > max {
        return invalid();
    }
    Ok(value)
}

/// Lowercase ASCII words joined by single hyphens, 3 to 120 characters.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct Slug(String);

impl Slug {
    pub fn parse(raw: &str) -> Result<Self, ApplicationError> {
        let value = raw.trim();
        let valid = (3..=120).contains(&value.len())
            && value.split('-').all(|word| {
                !word.is_empty()
                    && word
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            });
        if !valid {
            return invalid();
        }
        Ok(Self(value.to_owned()))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

macro_rules! string_enum {
    ($name:ident { $($variant:ident => $code:literal),+ $(,)? }) => {
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
        pub enum $name {
            $($variant,)+
        }

        impl $name {
            pub const ALL: &'static [$name] = &[$($name::$variant,)+];

            pub const fn code(self) -> &'static str {
                match self {
                    $($name::$variant => $code,)+
                }
            }

            pub fn parse(code: &str) -> Result<Self, ApplicationError> {
                match code {
                    $($code => Ok($name::$variant),)+
                    _ => Err(ApplicationError::InvalidInput),
                }
            }
        }

        /// Serialized as its code, as the views stored in idempotency
        /// receipts always were.
        impl Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.code())
            }
        }

        impl<'de> Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let code = String::deserialize(deserializer)?;
                Self::parse(&code)
                    .map_err(|_| serde::de::Error::unknown_variant(&code, &[$($code),+]))
            }
        }
    };
}

string_enum!(Category {
    EspressoMachine => "espresso_machine",
    Grinder => "grinder",
    Brewer => "brewer",
    WaterTreatment => "water_treatment",
    Accessory => "accessory",
    SparePart => "spare_part",
});

string_enum!(Condition {
    New => "new",
    Refurbished => "refurbished",
    Used => "used",
});

string_enum!(ProductStatus {
    Draft => "draft",
    Published => "published",
    Archived => "archived",
});

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Specification {
    pub label: String,
    pub value: String,
}

/// The editable fields of a product, validated and normalized.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProductDetails {
    pub slug: Slug,
    pub name: String,
    pub brand: String,
    pub model: String,
    pub category: Category,
    pub condition: Condition,
    pub summary: String,
    pub description: String,
    pub specifications: Vec<Specification>,
    pub price_vnd: Option<i64>,
}

/// Unvalidated product fields as they arrive from a client.
#[derive(Debug, Clone, Default)]
pub struct ProductInput<'a> {
    pub slug: &'a str,
    pub name: &'a str,
    pub brand: &'a str,
    pub model: &'a str,
    pub category: &'a str,
    pub condition: &'a str,
    pub summary: &'a str,
    pub description: &'a str,
    pub specifications: Vec<(&'a str, &'a str)>,
    pub price_vnd: Option<i64>,
}

impl ProductDetails {
    pub fn parse(input: &ProductInput<'_>) -> Result<Self, ApplicationError> {
        let name = text(input.name, 200, false)?;
        if name.is_empty() {
            return invalid();
        }
        if input.specifications.len() > MAX_SPECIFICATIONS {
            return invalid();
        }
        let specifications = input
            .specifications
            .iter()
            .map(|(label, value)| {
                let label = text(label, 80, false)?;
                let value = text(value, 300, false)?;
                if label.is_empty() || value.is_empty() {
                    return invalid();
                }
                Ok(Specification { label, value })
            })
            .collect::<Result<Vec<_>, _>>()?;
        if input
            .price_vnd
            .is_some_and(|price| !(0..=MAX_PRICE_VND).contains(&price))
        {
            return invalid();
        }
        Ok(Self {
            slug: Slug::parse(input.slug)?,
            name,
            brand: text(input.brand, 100, false)?,
            model: text(input.model, 100, false)?,
            category: Category::parse(input.category)?,
            condition: Condition::parse(input.condition)?,
            summary: text(input.summary, 300, false)?,
            description: text(input.description, 10_000, true)?,
            specifications,
            price_vnd: input.price_vnd,
        })
    }

    /// Stable bytes describing these fields, for idempotency fingerprints.
    pub fn canonical(&self) -> Result<Vec<u8>, ApplicationError> {
        serde_json::to_vec(&serde_json::json!([
            self.slug.as_str(),
            self.name,
            self.brand,
            self.model,
            self.category.code(),
            self.condition.code(),
            self.summary,
            self.description,
            self.specifications,
            self.price_vnd,
        ]))
        .map_err(|_| ApplicationError::Internal)
    }
}

/// Image alternative text: trimmed, at most 200 characters, single line.
pub fn alt_text(raw: &str) -> Result<String, ApplicationError> {
    text(raw, 200, false)
}

/// Contact details for the public website. Every field may be empty.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct SiteContact {
    pub company_name: String,
    pub phone: String,
    pub email: String,
    pub address: String,
    pub business_hours: String,
    pub map_url: String,
    /// The phone number registered with Zalo, for the website's Zalo action.
    pub zalo_phone: String,
}

/// A phone number as people write it: digits with spaces, +, (), . or -,
/// and 8 to 15 digits in all. Empty means not given.
fn phone_number(value: &str) -> Result<String, ApplicationError> {
    let phone = text(value, 40, false)?;
    let digits = phone.chars().filter(char::is_ascii_digit).count();
    if !phone.is_empty()
        && (!phone
            .chars()
            .all(|c| c.is_ascii_digit() || " +().-".contains(c))
            || !(8..=15).contains(&digits))
    {
        return invalid();
    }
    Ok(phone)
}

impl SiteContact {
    pub fn parse(input: &SiteContact) -> Result<Self, ApplicationError> {
        let phone = phone_number(&input.phone)?;
        let zalo_phone = phone_number(&input.zalo_phone)?;
        let email = text(&input.email, 254, false)?.to_ascii_lowercase();
        if !email.is_empty() {
            let Some((local, domain)) = email.split_once('@') else {
                return invalid();
            };
            if local.is_empty()
                || !domain.contains('.')
                || email.chars().any(|c| c.is_whitespace() || !c.is_ascii())
            {
                return invalid();
            }
        }
        let map_url = text(&input.map_url, 500, false)?;
        if !map_url.is_empty()
            && (!map_url.starts_with("https://") || map_url.chars().any(char::is_whitespace))
        {
            return invalid();
        }
        Ok(Self {
            company_name: text(&input.company_name, 200, false)?,
            phone,
            email,
            address: text(&input.address, 500, true)?,
            business_hours: text(&input.business_hours, 200, true)?,
            map_url,
            zalo_phone,
        })
    }
}

/// Product lifecycle: drafts are published (needs a photograph) or
/// archived; published products return to draft or are archived; archived
/// products are restored as drafts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Transition {
    Publish,
    Unpublish,
    Archive,
    Restore,
}

impl Transition {
    pub(crate) fn permission(self) -> Permission {
        match self {
            Self::Publish | Self::Unpublish => Permission::CatalogProductsPublish,
            Self::Archive | Self::Restore => Permission::CatalogProductsArchive,
        }
    }

    pub(crate) fn target(self, from: ProductStatus) -> Option<ProductStatus> {
        use ProductStatus::*;
        match (self, from) {
            (Self::Publish, Draft) => Some(Published),
            (Self::Unpublish, Published) => Some(Draft),
            (Self::Archive, Draft | Published) => Some(Archived),
            (Self::Restore, Archived) => Some(Draft),
            _ => None,
        }
    }

    /// Audit action and outbox event type.
    pub(crate) fn event(self) -> &'static str {
        match self {
            Self::Publish => "catalog.product.published",
            Self::Unpublish => "catalog.product.unpublished",
            Self::Archive => "catalog.product.archived",
            Self::Restore => "catalog.product.restored",
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input() -> ProductInput<'static> {
        ProductInput {
            slug: "la-marzocco-linea-pb-2gr",
            name: "  La Marzocco Linea PB  ",
            brand: "La Marzocco",
            model: "Linea PB 2GR",
            category: "espresso_machine",
            condition: "refurbished",
            summary: "Máy pha hai group, đã tân trang.",
            description: "Dòng 1\r\n\r\nDòng 2",
            specifications: vec![("Điện áp", "220 V")],
            price_vnd: Some(145_000_000),
        }
    }

    #[test]
    fn slugs_are_lowercase_hyphenated_words() {
        for good in ["abc", "linea-pb-2gr", "a1-b2"] {
            assert!(Slug::parse(good).is_ok(), "{good}");
        }
        for bad in [
            "ab",
            "Linea",
            "linea--pb",
            "-linea",
            "linea-",
            "máy-pha",
            "a b c",
            &"a".repeat(121),
        ] {
            assert!(Slug::parse(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn product_details_are_normalized_and_bounded() {
        let details = ProductDetails::parse(&input()).unwrap();
        assert_eq!(details.name, "La Marzocco Linea PB");
        assert_eq!(details.description, "Dòng 1\n\nDòng 2");
        assert_eq!(details.category, Category::EspressoMachine);

        let mut empty_name = input();
        empty_name.name = "   ";
        assert!(ProductDetails::parse(&empty_name).is_err());

        let mut negative = input();
        negative.price_vnd = Some(-1);
        assert!(ProductDetails::parse(&negative).is_err());

        let mut unknown = input();
        unknown.category = "vending_machine";
        assert!(ProductDetails::parse(&unknown).is_err());

        let mut control = input();
        control.summary = "bell\u{7}";
        assert!(ProductDetails::parse(&control).is_err());

        let mut blank_spec = input();
        blank_spec.specifications = vec![("Điện áp", " ")];
        assert!(ProductDetails::parse(&blank_spec).is_err());

        let mut too_many = input();
        too_many.specifications = vec![("a", "b"); MAX_SPECIFICATIONS + 1];
        assert!(ProductDetails::parse(&too_many).is_err());
    }

    #[test]
    fn site_contact_rejects_unsafe_links_and_malformed_values() {
        let valid = SiteContact {
            company_name: "Vietstar".into(),
            phone: "+84 (28) 1234-5678".into(),
            email: "Sales@Example.VN".into(),
            address: "Quận 1\nTP.HCM".into(),
            business_hours: "8:00–17:30".into(),
            map_url: "https://maps.example.com/?q=vietstar".into(),
            zalo_phone: "0901 234 567".into(),
        };
        assert_eq!(
            SiteContact::parse(&valid).unwrap().email,
            "sales@example.vn"
        );
        assert!(SiteContact::parse(&SiteContact::default()).is_ok());
        for broken in [
            SiteContact {
                map_url: "javascript:alert(1)".into(),
                ..valid.clone()
            },
            SiteContact {
                map_url: "http://maps.example.com".into(),
                ..valid.clone()
            },
            SiteContact {
                zalo_phone: "zalo.me/123".into(),
                ..valid.clone()
            },
            SiteContact {
                zalo_phone: "1234".into(),
                ..valid.clone()
            },
            SiteContact {
                phone: "call me".into(),
                ..valid.clone()
            },
            SiteContact {
                email: "no-at-sign".into(),
                ..valid.clone()
            },
        ] {
            assert!(SiteContact::parse(&broken).is_err());
        }
    }
}
