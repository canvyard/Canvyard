# Security policy

## Reporting a vulnerability

When private vulnerability reporting is enabled, open the repository’s **Security** tab on GitHub and select **Report a vulnerability**. Include the affected version or commit, the impact, and enough detail to verify the issue privately. Remove credentials, private project files, and chat data from any attachments.

If GitHub does not offer a private reporting option, wait for a private channel before sharing vulnerability details. Keep those details out of public issues, pull requests, and discussions.

## Local trust model

Canvyard is designed for a single user on a trusted machine. Keep the web server and daemon on loopback. Treat local access to the daemon as trusted and keep its ports off shared networks and public tunnels.

Provider CLIs can run actions in linked project directories using the privileges available to their processes and the provider’s configured permission settings. Approved widget fetch scripts run locally and receive the project’s current `.env`. Review code and permissions before granting approvals.

Project `.env` files contain plaintext. The app saves them with owner-only permissions on POSIX. Keep these files out of version control and protect the daemon’s data directory, which contains local project state and chat history.
