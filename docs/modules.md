# Module host context

BoardLab sends module iframes a `boardlab:module-context` message containing the resolved `theme`, display `user`, and deployment `basePath`. The `basePath` has no trailing slash. It is an empty string at the root and `/lab` for a `/lab/` deployment. Lease objects and tokens are never included. Module pages should use this context for links and must send `boardlab:refresh` when they need the host to reload.
