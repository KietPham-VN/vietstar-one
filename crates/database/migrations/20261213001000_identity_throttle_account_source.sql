-- Per-(account, source) login throttling: a tight limit for guesses from one
-- place, so the account-wide limit can be high enough that a distributed
-- attacker cannot cheaply keep an employee locked out.
ALTER TABLE identity_auth_throttle DROP CONSTRAINT identity_auth_throttle_bucket_check;
ALTER TABLE identity_auth_throttle ADD CONSTRAINT identity_auth_throttle_bucket_check
    CHECK (bucket IN ('login_account_source', 'login_account', 'login_source', 'reset_account', 'reset_source'));
