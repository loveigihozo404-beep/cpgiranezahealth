CREATE TABLE IF NOT EXISTS api_sessions (
 token_hash CHAR(64) NOT NULL PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL,
 expires_at DATETIME NOT NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 INDEX user_expiration(user_id,expires_at),
 INDEX expiration(expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS api_login_attempts (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 identity_hash CHAR(64) NOT NULL,
 attempted_at DATETIME NOT NULL,
 INDEX identity_attempt(identity_hash,attempted_at),
 INDEX attempted_at(attempted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
