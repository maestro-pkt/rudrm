# Sample content

With `SAMPLE_CONTENT_BUTTON=1` in `deploy/.env` (`setup.ps1` asks), **Shared with me** has an
**Add sample content** button, and on a public demo (`DEMO_ENROLL_DOMAIN`) each newcomer is sent the
samples at their first visit.

The samples are the documents in `server/samples/`, sent by **Demo User**: an account with no
certificate, so nobody can sign in as it. The server makes the account and its items the first time
they are wanted; there is nothing to post or set up. Each item lasts five years, and is made again
when wanted after that.

To turn the samples off, unset `SAMPLE_CONTENT_BUTTON`, or remove Demo User under **Admin →
People**. A changed file in `server/samples/` doesn't change items already made.
