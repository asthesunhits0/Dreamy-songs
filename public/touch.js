// Extend the touch area without enlarging the visible slider. A tap on the
// rail jumps to that value. Dragging a caption or grabbing near the thumb
// starts at the existing value, so the first touch never jolts the mix.
export function setupTouchRanges() {
  for (const area of document.querySelectorAll('.parameter, .equalizer label, #volume-panel')) {
    const range = area.querySelector('input[type=range]')
    const vertical = range.getAttribute('aria-orientation') === 'vertical'
    let drag

    function adjust(touch) {
      const at = vertical ? -touch.clientY : touch.clientX
      const ratio = Math.max(0, Math.min(1, (at - drag.origin) / drag.length))
      const previous = range.value
      range.valueAsNumber = Number(range.min) + ratio * (range.max - range.min)
      if (range.value !== previous) range.dispatchEvent(new Event('input', {bubbles:true}))
    }

    area.addEventListener('touchstart', event => {
      if (drag || range.disabled || event.target.closest('button') || event.touches.length !== 1) return
      event.preventDefault()
      const touch = event.changedTouches[0]
      const rect = range.getBoundingClientRect()
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)
      const thumb = rem * (vertical ? .9 : .96)
      const length = (vertical ? rect.height : rect.width) - thumb
      const start = (vertical ? -rect.bottom : rect.left) + thumb / 2
      const at = vertical ? -touch.clientY : touch.clientX
      const fraction = (range.valueAsNumber - range.min) / (range.max - range.min)
      const distance = at - (start + fraction * length)
      const caption = vertical ? touch.clientY < rect.top || touch.clientY > rect.bottom
        : area.classList.contains('parameter') && touch.clientY < rect.top
      const grab = caption || Math.abs(distance) < 15
      drag = {id:touch.identifier, origin:grab ? start + distance : start, length, initial:range.value}
      if (!grab) adjust(touch)
    }, {passive:false})

    area.addEventListener('touchmove', event => {
      if (!drag) return
      const touch = Array.from(event.changedTouches).find(t=>t.identifier===drag.id)
      if (!touch) return
      event.preventDefault()
      adjust(touch)
    }, {passive:false})

    function finish(event) {
      if (!drag || !Array.from(event.changedTouches).some(t=>t.identifier===drag.id)) return
      if (range.value !== drag.initial) range.dispatchEvent(new Event('change', {bubbles:true}))
      drag = null
    }
    area.addEventListener('touchend', finish)
    area.addEventListener('touchcancel', finish)
  }
}
