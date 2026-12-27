# How people sign in

Add providers under **Sign-in providers**. Google, Microsoft, GitLab, Keycloak, Authentik and anything
else that speaks OpenID Connect work from their issuer address; Facebook has its own kind. Each provider
needs the redirect address shown on its page registered on the provider's side.

Signing in opens a small window on the comment server, so nothing depends on third-party cookies. The
page that asked holds one half of a secret and the window hands the other half back to that page only,
so a sign-in link sent to someone else gives the sender nothing. A session only works for the site it
was made on, and the queue and the admin pages only accept a sign-in made on the server's own pages.

A person's name and picture are shown with their comments. Their email address is only shown to the
admin.

Signing in with a fediverse account is described in [fediverse.md](fediverse.md). The privacy policy and
terms that Google and Facebook ask for are described in [hosting.md](hosting.md#privacy-policy-and-terms).
