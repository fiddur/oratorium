# Put comments on a page

![A site's page in the admin: addresses, moderation, reviews, owners and the embed code](images/site.png)

Add a site under **Sites** in the admin and copy its embed code:

```html
<div id="oratorium"></div>
<script
  async
  src="https://comments.example.org/embed.js"
  data-site="my-site"
  data-page="YOUR-PAGE-ID"
></script>
```

`data-page` is your own lasting ID for the page. Leave it out to use the page's canonical address. The
comments take the page's font, text colour and link colour; set `--oratorium-accent`,
`--oratorium-surface` or `--oratorium-radius` on `#oratorium` to change them. The wording follows the
page's `lang` (English and Swedish so far).

**Ghost:** put the snippet in the theme's `post.hbs`, inside `{{#post}}`, with
`data-page="ghost-{{comment_id}}"`, and switch Ghost's own comments off.

The site's page in the admin lists the addresses that may show its comments. Pages anywhere else are
refused, and a sign-in made on one address cannot be used from another.

<img src="images/phone.jpg" width="320" alt="The comments on a dark page on a phone" />

The comments follow the page they are on, here a dark one on a phone.

## Reviews with stars

A site can ask for one to five stars with each new comment (Sites, "Reviews"). Replies carry no stars.
The widget shows the average above the comments, counting each person once, by their newest comment
with stars, and only comments readers can see. Changing the stars is an edit like any other: it shows
in the comment's history, and on a site that holds every comment it waits for approval again.

The widget also tells the page what it loaded, so the page can show the numbers somewhere else:

```js
document.addEventListener('oratorium:thread', (event) => {
  const { count, rating } = event.detail
  console.log(count, rating?.average, rating?.count)
})
```

`count` is the number of comments every reader can see. `rating` is `null` when the site does not ask
for stars or nobody has given any.
