function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function pad(value) {
  return String(value).padStart(2, "0");
}

export function slidesFilename(date = new Date()) {
  return `live-prompter-slides-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}.html`;
}

function slideMarkup(step, index, total) {
  const points = (step.points || [])
    .map((point) => `<li>${escapeHtml(point)}</li>`)
    .join("");
  const source = [step.fileName, step.locator].filter(Boolean).join(" · ");
  return `<section class="slide" data-index="${index}">
    <p class="kicker">Slide ${index + 1} of ${total}</p>
    <h2>${escapeHtml(step.title || "Point")}</h2>
    ${points ? `<ul>${points}</ul>` : `<p class="body">${escapeHtml(step.text || "")}</p>`}
    ${source ? `<p class="source">${escapeHtml(source)}</p>` : ""}
  </section>`;
}

export function slidesToHtml({ title, goal, audience, steps } = {}) {
  const deck = Array.isArray(steps) ? steps : [];
  const heading = escapeHtml(title || "Live Prompter");
  const slides = deck.length
    ? deck.map((step, index) => slideMarkup(step, index, deck.length)).join("\n")
    : `<section class="slide" data-index="0"><p class="kicker">Slide 1 of 1</p><h2>No Ordered points</h2><p class="body">Add Ordered material, then export complete slides again.</p></section>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${heading}</title>
  <style>
    :root { color-scheme: light; }
    * { box-sizing: border-box; }
    html, body { margin: 0; height: 100%; background: #f6f7f4; color: #1c2420; font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; }
    body { display: flex; flex-direction: column; }
    header { padding: 16px 20px 8px; }
    header h1 { margin: 0; font-size: 22px; }
    header p { margin: 4px 0 0; color: #4a554e; }
    main { flex: 1; position: relative; }
    .slide { display: none; min-height: calc(100% - 8px); padding: 28px 24px 88px; }
    .slide.is-active { display: block; }
    .kicker { margin: 0 0 12px; color: #7a4e00; font-size: 13px; font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
    h2 { margin: 0 0 16px; font-size: 32px; line-height: 1.2; }
    ul { margin: 0; padding-left: 1.2em; font-size: 22px; line-height: 1.4; }
    li { margin: 0 0 10px; }
    .body { font-size: 22px; line-height: 1.4; }
    .source { margin-top: 24px; color: #4a554e; }
    nav { position: sticky; bottom: 0; display: flex; gap: 8px; padding: 12px 16px 20px; background: #f6f7f4; }
    button { min-height: 44px; border: 0; border-radius: 12px; padding: 0 16px; font: inherit; font-weight: 700; }
    #prev, #next { background: #e0a84a; color: #1a1408; }
    #print { margin-left: auto; background: #e7ece8; }
    @media print {
      header, nav { display: none; }
      .slide { display: block !important; break-after: page; page-break-after: always; min-height: 100vh; }
    }
  </style>
</head>
<body>
  <header>
    <h1>${heading}</h1>
    ${goal ? `<p>Goal: ${escapeHtml(goal)}</p>` : ""}
    ${audience ? `<p>Audience: ${escapeHtml(audience)}</p>` : ""}
  </header>
  <main>
    ${slides}
  </main>
  <nav>
    <button type="button" id="prev">Prev</button>
    <button type="button" id="next">Next</button>
    <button type="button" id="print">Print</button>
  </nav>
  <script>
    const slides = [...document.querySelectorAll(".slide")];
    let index = 0;
    function show(next) {
      index = Math.max(0, Math.min(slides.length - 1, next));
      slides.forEach((slide, i) => slide.classList.toggle("is-active", i === index));
    }
    document.getElementById("prev").addEventListener("click", () => show(index - 1));
    document.getElementById("next").addEventListener("click", () => show(index + 1));
    document.getElementById("print").addEventListener("click", () => window.print());
    document.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight" || event.key === " ") show(index + 1);
      if (event.key === "ArrowLeft") show(index - 1);
    });
    document.addEventListener("click", (event) => {
      if (event.target.closest("button")) return;
      const mid = window.innerWidth / 2;
      show(event.clientX < mid ? index - 1 : index + 1);
    });
    show(0);
  </script>
</body>
</html>
`;
}
