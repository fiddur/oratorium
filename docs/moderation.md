# Moderation and safety

## Who can do what

| Role       | Can                                                                                 |
| ---------- | ----------------------------------------------------------------------------------- |
| Commenter  | Write, reply, edit and delete their own comments, change their shown name.          |
| Site owner | Approve, hide and show comments on their sites, on the page or in the queue.        |
| Admin      | Everything: sites, providers, people, blocking and unblocking, making others admin. |

A hidden comment disappears for readers but stays visible to its author, marked as hidden. A blocked
person can still read and sign in but cannot write, edit or upload.

## Holding comments

Each site chooses one of three: publish right away, hold a person's first comment, or hold everything.
Where everything is held, an edit to an approved comment waits for approval again.

![Waiting comments as the admin sees them on the page: Approve, Hide and Block. A site owner gets Approve and Hide.](images/owner.png)

Owners approve and hide on the page itself or in the queue in the admin:

![The queue in the admin, with two comments waiting for approval](images/queue.png)

## What it does with what people write

- Markdown is turned into HTML on the server only, then cleaned with DOMPurify against a short list of
  allowed tags. Typed HTML is shown as text. Links get `rel="nofollow ugc"`.
- Pictures can only be ones uploaded here. Photos are re-encoded to WebP, which also drops location
  data. SVG drawings are allowed: scripts, event handlers, links and outside references are removed
  with DOMPurify when they are uploaded, and they are served with a policy that forbids scripts.
- Markdown and drawings are processed on a separate thread with a one-second limit, so input made to be
  slow cannot hold up the server: such a comment is shown as plain text and such a drawing is refused.
  Drawings over 300 kB, very wide tables and very deep nesting are turned away before that. Photos must
  be JPEG, PNG, WebP, GIF or AVIF, told apart by their first bytes, at most 50 megapixels (16 for
  AVIF). Each is converted in a short-lived process of its own, one at a time, so its memory is
  given back when it ends and it is the first to go if memory runs out; a large photo can need 600 MB for a moment. A long animation keeps only its first picture.
- Limits per person: 8 comments or edits a minute and 150 a day (1 MB of text a day), 40 previews and
  20 uploads a minute (one at a time; the widget sends several pictures one after another), and three seconds of processing a minute. Sign-in starts are limited per
  visitor address, and notices to owners to 20 an hour per site.
