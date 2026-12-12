// Presentation only. Quotes and eligibility stay in app.js.
(function () {
  'use strict'
  const $ = id => document.getElementById(id)
  const L = window.damlaI18n
  function part(tag, content, parent) {
    const node = document.createElement(tag)
    node.textContent = content
    parent.append(node)
    return node
  }
  if ($('budget')) {
    const draw = () => {
      const amount = Number($('budget').value)
      $('cost').textContent = amount + ' USDC'
      $('sum').textContent = 4 * amount + ' USDC'
      document.querySelector('[data-node="0"]').textContent = amount + ' USDC'
      document.querySelectorAll('[data-weight]').forEach(node => {
        node.textContent = (amount * Number(node.dataset.weight) / 100).toLocaleString(L.locale) + ' USDC'
      })
    }
    $('budget').addEventListener('input', draw)
    draw()
    document.addEventListener('damla:language', draw)
    return
  }
  const size = $('basket-size')
  if (!size) return
  const trigger = (input, type = 'input') => input.dispatchEvent(new Event(type, { bubbles: true }))
  const options = Array.from(size.options, option => {
    const button = part('button', '', $('strategy'))
    button.type = 'button'
    button.onclick = () => {
      if (size.value === option.value) return
      size.value = option.value
      trigger(size, 'change')
    }
    return button
  })
  size.classList.add('enhanced')
  document.querySelectorAll('[data-quick]').forEach(button => {
    button.onclick = () => {
      $('amount').value = button.dataset.quick
      trigger($('amount'))
    }
  })
  const fields = [1, 2, 3].map(i => $('share-' + i))
  const sliders = fields.map((field, index) => {
    const row = document.createElement('div')
    row.className = 'slider-row'
    field.before(row)
    const input = part('input', '', row)
    input.type = 'range'
    input.min = 1
    row.append(field)
    input.oninput = () => {
      const others = fields.slice(0, Number(size.value)).filter(f => f !== field)
      const remaining = 100 - Number(input.value)
      field.value = input.value
      if (others.length === 2) {
        const weight = Number(others[0].value) / (Number(others[0].value) + Number(others[1].value))
        others[0].value = Math.max(1, Math.min(remaining - 1, Math.round(remaining * (weight || .5))))
      }
      others.at(-1).value = remaining - (others.length === 2 ? Number(others[0].value) : 0)
      trigger(field)
    }
    return input
  })
  const colors = ['#5486ff', '#6ce9fc', '#ffbe76']
  window.damlaProjection = function ({ amount, count, start, period, legs, invalid, pilot, format }) {
    document.querySelector('.shortcuts').hidden = pilot
    document.querySelectorAll('[data-quick]').forEach(b => b.setAttribute('aria-pressed', String(+b.dataset.quick === amount)))
    options.forEach((btn, i) => {
      btn.textContent = i ? L.t('pd.basket') + ' × ' + (i + 1) : L.t('basket.single')
      btn.setAttribute('aria-pressed', String(size.selectedIndex === i))
    })
    sliders.forEach((slider, i) => {
      slider.max = legs === 3 ? 98 : 99
      slider.value = fields[i].value
      slider.setAttribute('aria-label', fields[i].labels[0].textContent)
      slider.style.accentColor = colors[i]
    })
    const tower = $('tower')
    const axis = $('axis')
    tower.replaceChildren()
    axis.replaceChildren()
    $('readout').textContent = ''
    const total = $('total').textContent
    $('planned').textContent = $('jump-value').textContent = total
    $('formula').textContent = count + ' × ' + amount.toLocaleString(L.locale) + ' USDC'
    tower.hidden = axis.hidden = invalid || count > 18 || count < 2
    if (tower.hidden) return
    const weights = legs === 1 ? [100] : fields.slice(0, legs).map(f => +f.value)
    const date = i => format(start + i * period)
    for (let i = 0; i < count; i++) {
      const button = part('button', '', tower)
      button.type = 'button'
      const text = '#' + (i + 1) + ' · ' + date(i) + ' · ' + ((i + 1) * amount).toLocaleString(L.locale, {maximumFractionDigits:7}) + ' USDC'
      button.setAttribute('aria-label', text)
      button.onfocus = button.onpointerenter = button.onclick = () => { $('readout').textContent = text }
      const bar = part('span', '', button)
      bar.style.height = 100 * (i + 1) / count + '%'
      weights.forEach((weight, j) => {
        const layer = part('i', '', bar)
        layer.style.height = weight + '%'
        layer.style.setProperty('--paint', colors[j])
      })
    }
    tower.onpointerleave = () => { $('readout').textContent = '' }
    part('span', date(0), axis)
    part('span', date(count - 1), axis)
  }
})()
