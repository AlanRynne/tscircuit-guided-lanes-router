// Theme toggle and the click-to-enlarge viewer (wheel zoom, drag to pan, arrows to flip between a group's images).
(function () {
  var root = document.documentElement
  var saved = null
  try { saved = localStorage.getItem("theme") } catch (e) {}
  if (saved) root.setAttribute("data-theme", saved)
  var tb = document.getElementById("theme-toggle")
  if (tb) {
    var label = function () {
      var dark = root.getAttribute("data-theme") === "dark" || (!root.getAttribute("data-theme") && matchMedia("(prefers-color-scheme: dark)").matches)
      tb.textContent = dark ? "Light theme" : "Dark theme"
      return dark
    }
    label()
    tb.addEventListener("click", function () {
      var next = label() ? "light" : "dark"
      root.setAttribute("data-theme", next)
      try { localStorage.setItem("theme", next) } catch (e) {}
      label()
    })
  }

  var dlg = document.getElementById("zoom")
  if (!dlg || !dlg.showModal) return
  var stage = dlg.querySelector(".zoom-stage")
  var img = stage.querySelector("img")
  var cap = dlg.querySelector(".cap")
  var tabs = dlg.querySelector(".tabs")
  var group = []
  var idx = 0
  var s = 1, tx = 0, ty = 0
  var opener = null

  function apply() { img.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + s + ")" }
  function fit() {
    var w = img.naturalWidth || 800, h = img.naturalHeight || 600
    var W = stage.clientWidth, H = stage.clientHeight - 48
    s = Math.min(W / w, H / h)
    tx = (W - w * s) / 2
    ty = 48 + (H - h * s) / 2
    apply()
  }
  function show(i, keepView) {
    idx = (i + group.length) % group.length
    var b = group[idx]
    img.onload = function () { if (!keepView) fit() }
    img.src = b.dataset.full
    img.alt = b.dataset.caption || ""
    cap.textContent = b.dataset.caption || ""
    Array.prototype.forEach.call(tabs.children, function (t, k) { t.setAttribute("aria-pressed", String(k === idx)) })
    if (keepView && img.complete) apply()
  }
  function open(btn) {
    opener = btn
    var gid = btn.dataset.group
    group = gid ? Array.prototype.slice.call(document.querySelectorAll('.shot[data-group="' + gid + '"]')).filter(function (b) { return b.dataset.full }) : [btn]
    tabs.replaceChildren()
    group.forEach(function (b, k) {
      var t = document.createElement("button")
      t.type = "button"
      t.textContent = (k + 1) + " " + (b.dataset.label || "image")
      t.addEventListener("click", function () { show(k, true) })
      tabs.appendChild(t)
    })
    dlg.showModal()
    show(group.indexOf(btn), false)
  }
  function zoomAt(f, cx, cy) {
    var ns = Math.max(0.05, Math.min(40, s * f))
    tx = cx - (cx - tx) * (ns / s)
    ty = cy - (cy - ty) * (ns / s)
    s = ns
    apply()
  }
  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest(".shot[data-full]")
    if (b) open(b)
  })
  stage.addEventListener("wheel", function (e) {
    e.preventDefault()
    var r = stage.getBoundingClientRect()
    zoomAt(e.deltaY < 0 ? 1.2 : 1 / 1.2, e.clientX - r.left, e.clientY - r.top)
  }, { passive: false })
  var drag = null
  stage.addEventListener("pointerdown", function (e) {
    drag = { x: e.clientX, y: e.clientY, tx: tx, ty: ty }
    stage.setPointerCapture(e.pointerId)
    stage.classList.add("drag")
  })
  stage.addEventListener("pointermove", function (e) {
    if (!drag) return
    tx = drag.tx + e.clientX - drag.x
    ty = drag.ty + e.clientY - drag.y
    apply()
  })
  stage.addEventListener("pointerup", function () { drag = null; stage.classList.remove("drag") })
  stage.addEventListener("dblclick", fit)
  dlg.querySelector("[data-act=in]").addEventListener("click", function () { zoomAt(1.4, stage.clientWidth / 2, stage.clientHeight / 2) })
  dlg.querySelector("[data-act=out]").addEventListener("click", function () { zoomAt(1 / 1.4, stage.clientWidth / 2, stage.clientHeight / 2) })
  dlg.querySelector("[data-act=fit]").addEventListener("click", fit)
  dlg.querySelector("[data-act=close]").addEventListener("click", function () { dlg.close() })
  dlg.addEventListener("close", function () { if (opener) opener.focus() })
  dlg.addEventListener("keydown", function (e) {
    var step = 60
    if (e.key === "+" || e.key === "=") zoomAt(1.4, stage.clientWidth / 2, stage.clientHeight / 2)
    else if (e.key === "-") zoomAt(1 / 1.4, stage.clientWidth / 2, stage.clientHeight / 2)
    else if (e.key === "0") fit()
    else if (e.key === "ArrowLeft" && e.shiftKey) { tx += step; apply() }
    else if (e.key === "ArrowRight" && e.shiftKey) { tx -= step; apply() }
    else if (e.key === "ArrowUp" && e.shiftKey) { ty += step; apply() }
    else if (e.key === "ArrowDown" && e.shiftKey) { ty -= step; apply() }
    else if (e.key === "ArrowLeft" || e.key === "[") show(idx - 1, true)
    else if (e.key === "ArrowRight" || e.key === "]") show(idx + 1, true)
    else if (/^[1-9]$/.test(e.key) && group[+e.key - 1]) show(+e.key - 1, true)
    else return
    e.preventDefault()
  })
  window.addEventListener("resize", function () { if (dlg.open) fit() })
})()
