# Security policy

## Supported versions

The latest release of Tau receives security fixes. Older releases may not.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Use GitHub's private reporting flow: on the repository's **Security** tab choose
**Report a vulnerability** (GitHub Security Advisories). Include:

- the Tau version and macOS version,
- what you did, what happened, and what you expected,
- a minimal reproduction if you have one.

You can expect an acknowledgement within a few days. Once a fix is ready it is
released together with an advisory that credits the reporter, unless you ask to
stay anonymous.

## Scope notes

Tau executes notebook code with the current user's permissions by design; that
is not a vulnerability by itself. Reports that are in scope include escaping
the HTML-output sandbox, reading or writing files the UI did not ask for,
bypassing the notebook trust gate, and updater or release-signing problems.

Restricted mode only denies network access to code cells; it is not a sandbox
for file access, and bypassing it for file access is a known limitation rather
than a vulnerability.
