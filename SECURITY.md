# Security

SightLift Free for Claude runs inside the person's own Claude.
It reads their Claude history where it already is, writes one folder, and makes no network request.
A report that it sends data anywhere, reads more than its README says, or can be made to follow instructions planted in a conversation is a security report.

## Reporting a problem

Email security@sightlift.ai with what you found and how to reproduce it.
Please don't open a public issue for a security problem.
SightLift answers within two business days.

## Supported versions

Only the latest published version gets fixes.
The prompt on sightlift.ai/free names an exact version, so a fix ships as a new version and a new prompt.
A skill saved from 0.0.23 on asks npm for the latest version each time it runs, runs that one, and tells the person it did.
Every version it can run is published, cannot change, and is public to read, as the pinned one is.
A skill saved from 0.0.22 or earlier keeps running its version until the person runs the prompt from sightlift.ai/free again and saves the skill it offers.
