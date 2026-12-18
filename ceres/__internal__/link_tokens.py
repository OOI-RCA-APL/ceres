import hashlib
import secrets

__all__ = ["new_link_token", "link_token_hash"]


def new_link_token() -> str:
    """Make the secret part of a single-use link.

    Returns:
        32 random bytes as base64url.
    """
    return secrets.token_urlsafe(32)


def link_token_hash(token: str) -> str:
    """Hash a link token the way it is stored.

    Args:
        token: The token from a link.

    Returns:
        The token's SHA-256 as lowercase hex.
    """
    return hashlib.sha256(token.encode()).hexdigest()
