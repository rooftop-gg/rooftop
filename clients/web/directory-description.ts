/** Closed colour vocabulary shared with native clients. Never parse markup or URLs. */
export function directoryDescription(raw: string): DocumentFragment {
  const fragment = document.createDocumentFragment()
  let offset = 0
  for (const match of raw.matchAll(/\[(accent|green|gold):([^\[\]]+)\]/g)) {
    fragment.append(raw.slice(offset, match.index))
    const label = document.createElement('span')
    label.className = 'directory-' + match[1]
    label.textContent = match[2]!
    fragment.append(label)
    offset = match.index + match[0].length
  }
  fragment.append(raw.slice(offset))
  return fragment
}
