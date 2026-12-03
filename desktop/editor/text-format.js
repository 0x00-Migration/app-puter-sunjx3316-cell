// A textarea exposes every line break as LF. Retain the file's original
// separators separately so editing one paragraph does not rewrite its neighbours.
class EditorText {
  constructor(source) {
    this.bom = source.startsWith('\uFEFF') ? '\uFEFF' : ''
    const raw = source.slice(this.bom.length)
    const endings = raw.match(/\r\n|[\r\n]/g) || []
    this.defaultEnding = endings[0] || '\n'
    this.endings = endings.some(ending => ending !== this.defaultEnding) ? endings : null
    this.text = raw.replace(/\r\n?/g, '\n')
  }

  update(next, selection) {
    const old = this.text
    this.text = next
    if (!this.endings || old === next) return

    // A beforeinput selection disambiguates adjacent identical blank lines.
    // Input methods and undo can change text on either side of the selection.
    let start = 0
    const prefixLimit = Math.min(old.length, next.length, selection?.start ?? old.length)
    while (start < prefixLimit && old[start] === next[start]) start++
    let oldEnd = old.length
    let newEnd = next.length
    const suffixLimit = Math.max(start, selection?.end ?? start)
    while (oldEnd > suffixLimit && newEnd > start && old[oldEnd - 1] === next[newEnd - 1]) {
      oldEnd--
      newEnd--
    }

    const removed = this.countBreaks(old, start, oldEnd)
    const inserted = this.countBreaks(next, start, newEnd)
    if (removed === inserted) return
    const first = this.countBreaks(old, 0, start)
    const kept = Math.min(removed, inserted)
    // A newly split line inherits its terminating separator. At EOF use the
    // preceding line's style. Preserve all untouched separators on both sides.
    const style = this.endings[first + kept] ?? this.endings[first + kept - 1] ?? this.defaultEnding
    this.endings = this.endings.slice(0, first + kept).concat(
      Array(inserted - kept).fill(style), this.endings.slice(first + removed))
  }

  countBreaks(text, start, end) {
    let count = 0
    for (let index = start; index < end; index++) if (text[index] === '\n') count++
    return count
  }

  serialize() {
    let index = 0
    const replacement = this.endings ? () => this.endings[index++] : this.defaultEnding
    return this.bom + this.text.replace(/\n/g, replacement)
  }
}
