CREATE TABLE IF NOT EXISTS api_email_outbox (
 id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL,
 purpose VARCHAR(16) NOT NULL,
 token_hash VARCHAR(255) NOT NULL,
 code_ciphertext VARBINARY(64) NOT NULL,
 code_nonce BINARY(12) NOT NULL,
 code_tag BINARY(16) NOT NULL,
 status ENUM('queued','processing','sent','failed','cancelled') NOT NULL DEFAULT 'queued',
 attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
 max_attempts TINYINT UNSIGNED NOT NULL DEFAULT 5,
 available_at DATETIME NOT NULL,
 locked_until DATETIME NULL,
 lease_token CHAR(32) NULL,
 last_error_code VARCHAR(40) NULL,
 sent_at DATETIME NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
 INDEX claimable(status,available_at,id),
 INDEX user_purpose_status(user_id,purpose,status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS api_email_requests (
 idempotency_key CHAR(64) PRIMARY KEY,
 outbox_id BIGINT UNSIGNED NOT NULL,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 INDEX outbox_id(outbox_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS api_registration_claims (
 email_hash CHAR(64) PRIMARY KEY,
 user_id BIGINT UNSIGNED NOT NULL UNIQUE,
 created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
