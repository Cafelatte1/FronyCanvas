# Security

FronyCanvas is designed for a single user on the same machine. The provided Compose configuration binds its port to loopback and the app does not provide authentication or transport encryption for public access. Do not expose it directly to the internet or share its data directory with untrusted users.

To report a suspected vulnerability, use GitHub's private vulnerability reporting for the repository if that option is available. If it is unavailable, contact the repository maintainers privately before posting details publicly. Include affected versions, reproduction steps, and impact, without sharing personal workspace content or credentials.

Only the latest release (see the repository's Releases page) is supported: security fixes ship in the next release as maintainers are able.
