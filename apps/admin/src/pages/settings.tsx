import type { ServerInfo } from '@oratorium/shared'

import type { Page } from '../shared.ts'

import { useLoad, useTitle } from '../hooks.ts'
import { Problem } from '../parts.tsx'
import { countOf, sizeOf } from '../text.ts'

export const Settings = ({ api }: Page) => {
  const info = useLoad(() => api.get<ServerInfo>('/api/admin/info'), [])

  useTitle('Settings')

  return (
    <>
      <div class="crumbs">
        <h1>Settings</h1>
        <p class="lead">
          How this server is set up. These are decided where the server is started, so they can be read here
          but not changed.
        </p>
      </div>
      <Problem failure={info.failure} />
      {info.data === undefined ? null : (
        <section class="card form" aria-label="About this server">
          <dl class="facts roomy">
            <dt>Public address</dt>
            <dd>
              <code class="mono">{info.data.public_url}</code>
            </dd>
            <dt>Version</dt>
            <dd>
              <code class="mono">{info.data.build}</code>
            </dd>
            <dt>Email notices</dt>
            <dd>
              {info.data.mail ? (
                'Set up. Site owners get the notices chosen for each site.'
              ) : (
                <>
                  Not set up. Set <code class="mono">SMTP_URL</code> to send notices to site owners.
                </>
              )}
            </dd>
            <dt>Pictures stored</dt>
            <dd>
              {info.data.image_count === 0
                ? 'None'
                : `${countOf(info.data.image_count, 'picture', 'pictures')}, ${sizeOf(info.data.image_bytes)}`}
            </dd>
            <dt>Database size</dt>
            <dd>{sizeOf(info.data.database_bytes)}</dd>
            <dt>Source code</dt>
            <dd>
              <a href={info.data.source_url}>{info.data.source_url}</a>
              <div class="meta">
                Oratorium is free software under the GNU Affero General Public License. Anyone who uses this
                server may have the source of the version it runs.
              </div>
            </dd>
          </dl>
        </section>
      )}
    </>
  )
}
