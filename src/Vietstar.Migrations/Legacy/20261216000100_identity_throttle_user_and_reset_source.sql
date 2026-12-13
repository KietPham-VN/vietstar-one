-- Login attempts are also counted per resolved account, so alternating the
-- username and email of one account does not double its limit. Reset requests
-- get a tight per-(account, source) bucket under a higher account-wide
-- ceiling, so one anonymous source cannot exhaust a victim's reset requests.
ALTER TABLE identity_auth_throttle DROP CONSTRAINT identity_auth_throttle_bucket_check;
ALTER TABLE identity_auth_throttle ADD CONSTRAINT identity_auth_throttle_bucket_check
    CHECK (bucket IN (
        'login_account_source', 'login_account', 'login_user', 'login_source',
        'reset_account_source', 'reset_account', 'reset_source'
    ));
