# Notifications

Signed-in people can get push notifications about comments. Oratorium sends them itself, so a site needs
nothing beyond the embed code. Tapping one opens the comment on the site's own page. Each person is told
about:

- replies in threads they started or wrote in;
- new comments on pages they follow. Commenting on a page follows it, and anyone signed in can press
  **Follow this page** by the comments, also before the first comment;
- every comment on the sites they own, also those waiting for approval, which lead to the approval page.
  This does not depend on the site's setting for email. An admin who wants it has to be added as an owner.

A held comment is only told to owners; the others hear of it once, when it is approved. Edits are not told
about, except to owners when an edit has to be approved. Replies read from the fediverse count like any
other comment. Nobody is told about their own comments. One person gets at most 40 an hour.

Browsers only let the comment server's own address ask for permission, so turning notifications on opens a
small window there. Turned on by the comments, it covers that site; turned on under **Notifications** in
the admin, which is open to everyone who can sign in, it covers every site on the server. That page also
lists the devices and the followed pages, chooses what to be told about, and sends a test. Signing out
turns off what was turned on from that sign-in. A sign-in lasts 90 days; when it runs out, a last
notification says so, and turning them on again takes a new sign-in. A browser tells one person at a time:
turning notifications on as someone else ends them for the one before.

- iPhones and iPads (iOS 16.4 or later) only allow it from the Home Screen: open
  `/admin/notifications` on the comment server, add it to the Home Screen, open it there and sign in.
- `PUBLIC_URL` has to be HTTPS (or `localhost`), and the server has to reach the browsers' push services
  (Google, Mozilla, Apple, Microsoft). The text is encrypted for the browser; the service sees when
  something is sent, but not what.
- The key pair that identifies the server is made at the first start and kept in `push-keys`. If it is
  lost, everyone has to turn notifications on again.
