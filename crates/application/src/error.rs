use vietstar_shared_kernel::DomainError;

/// Public application errors carry stable categories and no raw backend details.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum ApplicationError {
    #[error("invalid input")]
    InvalidInput,
    #[error("resource not found")]
    NotFound,
    #[error("resource conflict")]
    Conflict,
    #[error("failed precondition")]
    FailedPrecondition,
    #[error("authentication required")]
    Unauthenticated,
    #[error("permission denied")]
    PermissionDenied,
    #[error("resource limit exceeded")]
    ResourceExhausted,
    #[error("concurrent modification")]
    ConcurrencyConflict,
    #[error("infrastructure unavailable")]
    Infrastructure,
    #[error("internal error")]
    Internal,
}

impl ApplicationError {
    pub const fn code(self) -> &'static str {
        match self {
            Self::InvalidInput => "invalid_input",
            Self::NotFound => "not_found",
            Self::Conflict => "conflict",
            Self::FailedPrecondition => "failed_precondition",
            Self::Unauthenticated => "unauthenticated",
            Self::PermissionDenied => "permission_denied",
            Self::ResourceExhausted => "resource_exhausted",
            Self::ConcurrencyConflict => "concurrency_conflict",
            Self::Infrastructure => "infrastructure_unavailable",
            Self::Internal => "internal_error",
        }
    }
}

impl From<DomainError> for ApplicationError {
    fn from(value: DomainError) -> Self {
        match value {
            DomainError::InvalidIdentifier
            | DomainError::InvalidAggregateVersion
            | DomainError::InvalidCurrency => Self::InvalidInput,
            DomainError::CurrencyMismatch | DomainError::UncommittedAggregateVersion => {
                Self::FailedPrecondition
            }
            DomainError::AggregateVersionExhausted | DomainError::AmountOverflow => {
                Self::ResourceExhausted
            }
            DomainError::InvalidEventName => Self::Internal,
        }
    }
}
