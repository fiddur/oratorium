const hueOf = (name: string): number => {
  let hue = 7
  for (let index = 0; index < name.length; index += 1) hue = (hue * 31 + name.charCodeAt(index)) % 360

  return hue
}

export const Stars = ({ rating, label }: { rating: number; label?: string }) => (
  <span
    class="stars"
    role={label === undefined ? undefined : 'img'}
    aria-label={label}
    aria-hidden={label === undefined}
  >
    {'★'.repeat(Math.min(Math.max(rating, 0), 5))}
    <span class="off">{'☆'.repeat(5 - Math.min(Math.max(rating, 0), 5))}</span>
  </span>
)

export const Avatar = ({ name, url, size }: { name: string; url: string | null; size: number }) =>
  url === null ? (
    <span
      class="av"
      aria-hidden="true"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        fontSize: `${Math.round(size * 0.42)}px`,
        background: `hsl(${hueOf(name)} 42% 82%)`,
        color: `hsl(${hueOf(name)} 35% 24%)`,
      }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  ) : (
    <img class="av" src={url} alt="" width={size} height={size} loading="lazy" />
  )
