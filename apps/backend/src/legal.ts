import type { Operator } from '@oratorium/shared'

import type { Config } from './config.ts'
import type { Html } from './html.ts'

import { html } from './html.ts'
import { shell } from './pages.ts'

interface Needs {
  config: Pick<Config, 'public_url' | 'source_url'>
  operator: Operator
}

const UPDATED = '26 December 2026'

const contactOf = (contact: string): Html =>
  html`<a href="${/^https?:/i.test(contact) ? contact : `mailto:${contact}`}">${contact}</a>`

const runBy = ({ config, operator }: Needs): Html => {
  const { host } = new URL(config.public_url)
  const { name, contact } = operator

  return html`<p>
      Oratorium at ${host} is a comment service. It is run by
      ${name === '' ? 'the person who set up this server' : html`<strong>${name}</strong>`}, called “the
      operator” on this page.
    </p>
    <p>
      ${
        contact === ''
          ? 'To reach the operator, write to the website where you saw the comments.'
          : html`You can reach the operator at ${contactOf(contact)}.`
      }
    </p>`
}

const page = (title: string, body: Html): string =>
  shell(
    title,
    html`<div>
        <h1>${title}</h1>
        <p class="quiet">Last changed ${UPDATED}</p>
      </div>
      ${body}
      <p class="foot"><a href="/privacy">Privacy policy</a> · <a href="/terms">Terms of use</a></p>`,
    { document: true },
  )

export const privacyPage = (needs: Needs): string =>
  page(
    'Privacy policy',
    html`<section>
        <h2>Who is responsible</h2>
        ${runBy(needs)}
        <p>
          Websites that show comments from this server have their own owners and their own privacy policies.
          This page is about the comments only.
        </p>
      </section>
      <section>
        <h2>If you only read</h2>
        <p>
          You need no account to read comments, and nothing about you is saved in the database. There are no
          cookies, no advertising and no tracking. As on any web server, the technical log notes the address
          of each request, the IP address it came from and the time. It is used to find faults and stop abuse.
        </p>
      </section>
      <section>
        <h2>When you sign in with Google or another service</h2>
        <p>
          You sign in through a service you already use, such as Google. Oratorium never sees your password.
          From Google, and from other services that offer it, Oratorium receives and keeps:
        </p>
        <ul>
          <li>the ID that service has for you, to recognise you the next time;</li>
          <li>your name, shown with your comments. You can change it here after signing in;</li>
          <li>a small copy of your profile picture, shown with your comments;</li>
          <li>
            your email address, shown only to the administrators of this server. If you look after a site
            here, it is also used to tell you about new comments.
          </li>
        </ul>
        <p>
          This is all that is kept from your Google account. It is used only to run the comments: to sign you
          in, to show who wrote what, and to deal with abuse. It is never sold, never used for advertising and
          never used to train AI models. The access that Google gives during sign-in is used once, to read
          these details, and is not kept.
        </p>
      </section>
      <section>
        <h2>What else is saved</h2>
        <ul>
          <li>
            Your comments, with any stars and pictures you add, and which page they are on. Earlier versions
            of an edited comment are kept, and readers can open them.
          </li>
          <li>When your account was made, when you last signed in, with which service and on which site.</li>
          <li>The pages you follow, and which notifications you want.</li>
          <li>
            If you turn on notifications: the address your browser gives for them, and the kind of browser and
            device.
          </li>
          <li>
            If you connect a Mastodon or other fediverse account: its name, its address and the permission to
            post from it. Signing in with such an account connects it too.
          </li>
          <li>If you are blocked: when, and the administrator’s note about why.</li>
        </ul>
        <p>
          Your own browser keeps your sign-in, a comment you have not finished and a few choices. They are
          there to make the comments work and are not used to follow you.
        </p>
      </section>
      <section>
        <h2>Replies from the fediverse</h2>
        <p>
          When someone posts their comment from a fediverse account, replies to that post that anyone can read
          are copied here and shown under the comment, with the writer’s name, picture and a link to their
          profile. If such a reply is edited, readers can open the earlier version. A reply that is deleted
          where it was written is removed here too, for as long as the post is followed, which is up to half a
          year and ends if the comment is deleted. After that, or to have the name and picture removed as
          well, ask the operator.
        </p>
      </section>
      <section>
        <h2>Who can see it</h2>
        <ul>
          <li>
            Everyone: your published comments, with your name and picture. A comment that is waiting for
            approval or hidden is seen by you, the site’s owners and the administrators.
          </li>
          <li>
            The owners of the site you comment on: your comments there, also in notices by email or
            notification.
          </li>
          <li>
            Your fediverse server, everyone who reads it and the servers it passes posts on to: comments you
            also post from a connected account, with the stars, the page’s address and the site’s hashtags.
            The box for this under the comment field is ticked from the start; untick it to keep a comment on
            the page only.
          </li>
          <li>
            The makers of browsers, such as Google, Apple and Mozilla: they deliver notifications. The text is
            encrypted, so they see that something is sent but not what.
          </li>
          <li>Companies the operator uses to run the server and send email, for that purpose only.</li>
        </ul>
        <p>
          Your details are not given to anyone else, unless the law requires it. Some of those above may be
          outside the EU.
        </p>
      </section>
      <section>
        <h2>How long it is kept</h2>
        <ul>
          <li>
            Comments are kept until you delete them. Deleting one removes its text and its earlier versions at
            once, and also the post made from it if that fediverse account is still connected. If others have
            replied, an empty “removed” mark stays in its place.
          </li>
          <li>
            Pictures go when the comment they are in is deleted. A picture you uploaded but never used in a
            comment is kept as long as your account.
          </li>
          <li>Your account is kept until you ask for it to be removed.</li>
          <li>
            A sign-in lasts at most 90 days. Signing out ends it, and stops the notifications you turned on
            from it.
          </li>
          <li>
            Disconnecting a fediverse account deletes the permission to post from it. Posts already made stay
            on that server until you delete them there.
          </li>
          <li>Backups and technical logs may hold older data for a while longer.</li>
        </ul>
      </section>
      <section>
        <h2>How it is protected</h2>
        <p>
          ${needs.config.public_url.startsWith('https:') && 'Connections to the server are encrypted.'} Only
          the operator has access to the server and its database, and your sign-ins are stored in a form that
          cannot be used to sign in as you.
        </p>
      </section>
      <section>
        <h2>Your rights</h2>
        <p>
          You can change your name and edit or delete your comments yourself. Ask the operator if you want a
          copy of what is saved about you, want something corrected, or want your account and what you have
          written removed. You can also object to how your details are used. You can take back Oratorium’s
          access in your Google account’s settings at any time.
        </p>
        <p>
          In terms of the EU’s data protection law (GDPR), your details are handled to give you the service
          you asked for, and because the operator has a legitimate interest in keeping the comments working
          and free from abuse. Notifications are sent only if you turn them on, and you can turn them off
          again. If you think your details are handled wrongly, you can complain to the data protection
          authority where you live.
        </p>
      </section>
      <section>
        <h2>Changes</h2>
        <p>
          If this policy changes, the new version is put here with a new date. Your details will not be used
          in a new way without telling you first.
        </p>
      </section>`,
  )

export const termsPage = (needs: Needs): string =>
  page(
    'Terms of use',
    html`<section>
        <h2>What this is</h2>
        ${runBy(needs)}
        <p>
          By signing in or commenting you agree to these terms. The
          <a href="/privacy">privacy policy</a> says how your details are handled. Websites that show comments
          from here may have rules of their own as well.
        </p>
      </section>
      <section>
        <h2>Your account</h2>
        <p>
          You sign in through another service, such as Google. You must be at least 13, and old enough to
          agree to this yourself where you live. Do not pretend to be someone else, and keep the account you
          sign in with safe: you answer for what is written from it.
        </p>
      </section>
      <section>
        <h2>What you write</h2>
        <p>
          Your comments and pictures stay yours. You let the operator store them and show them on the page
          where you wrote them, and in notices about them, until you delete them. A comment you also post from
          your fediverse account is published there too, under that server’s rules.
        </p>
        <p>Only post what you have the right to post. Do not post anything that:</p>
        <ul>
          <li>is against the law, or threatens, harasses or incites hatred against anyone;</li>
          <li>gives away someone else’s private details;</li>
          <li>is advertising or spam;</li>
          <li>is meant to deceive, or to harm or overload this server or its readers.</li>
        </ul>
      </section>
      <section>
        <h2>Moderation</h2>
        <p>
          A site can hold comments until its owner has approved them. Site owners and administrators can hide
          comments that break these terms or do not suit the site, and administrators can block a person from
          commenting. People make these decisions, not software. To report a comment, or if you think a
          decision about yours was wrong, contact the operator.
        </p>
      </section>
      <section>
        <h2>The service</h2>
        <p>
          Oratorium is offered free of charge and as it is. It may change, be away for a time or close down,
          and comments may be lost, so keep a copy of anything that matters to you. Comments are the opinions
          of those who wrote them.
        </p>
        <p>
          As far as the law allows, the operator is not liable for losses that come from using the service.
          Nothing here takes away rights the law gives you as a consumer.
        </p>
      </section>
      <section>
        <h2>Leaving, and changes</h2>
        <p>
          You can stop at any time, delete your comments and ask the operator to remove your account. If these
          terms change, the new version is put here with a new date, and applies to what you do after that.
        </p>
      </section>
      <section>
        <h2>The software</h2>
        <p>
          Oratorium is free software under the GNU Affero General Public License. Its
          <a href="${needs.config.source_url}">source code</a> is open to everyone.
        </p>
      </section>`,
  )
