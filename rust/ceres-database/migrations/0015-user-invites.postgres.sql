-- An invite lets a user an administrator created set their own password once, before it expires.
CREATE TABLE user_invites (
    user_id UUID NOT NULL,
    token TEXT NOT NULL,
    expires TIMESTAMP WITH TIME ZONE NOT NULL,
    created TIMESTAMP WITH TIME ZONE NOT NULL,
    inviter_id UUID,
    CONSTRAINT pk_user_invites PRIMARY KEY (user_id),
    CONSTRAINT uq_user_invites__token UNIQUE (token),
    CONSTRAINT fk_user_invites__user_id__users__id FOREIGN KEY(user_id) REFERENCES users (id) ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT fk_user_invites__inviter_id__users__id FOREIGN KEY(inviter_id) REFERENCES users (id) ON DELETE SET NULL ON UPDATE CASCADE
);
