-- A password reset lets a user set a new password once, before it expires.
CREATE TABLE user_password_resets (
    user_id CHAR(32) NOT NULL,
    token TEXT NOT NULL,
    expires TIMESTAMP NOT NULL,
    created TIMESTAMP NOT NULL,
    requester_id CHAR(32),
    CONSTRAINT pk_user_password_resets PRIMARY KEY (user_id),
    CONSTRAINT uq_user_password_resets__token UNIQUE (token),
    CONSTRAINT fk_user_password_resets__user_id__users__id FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_user_password_resets__requester_id__users__id FOREIGN KEY(requester_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE
);
