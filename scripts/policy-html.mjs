export function renderPolicyHtml(page, hasIcon, content) {
  const pageMeta = page.policyPages[content.key];
  const lastUpdated = formatPolicyDate(page.policyOnly ? page.effectiveDate : (page.effectiveDate || page.generatedAt));
  const sections = content.sections.map(section => `
      <section>
        <h2>${escapeHtml(section.title)}</h2>
        <ul>
          ${section.items.map(item => `<li>${escapeHtml(item)}</li>`).join('\n          ')}
        </ul>
      </section>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(pageMeta.title)}</title>
  ${page.policyOnly && !page.publication.ownerReviewComplete ? '<meta name="robots" content="noindex,nofollow">' : ''}
  <style>
    :root {
      color-scheme: light;
      --ink: #101828;
      --muted: #52637a;
      --line: #d9e2ef;
      --panel: #ffffff;
      --page: #edf3fa;
      --blue: #2457d6;
      --blue-dark: #173b93;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      color: var(--ink);
      background: linear-gradient(180deg, #f6f9fd 0%, var(--page) 100%);
      line-height: 1.55;
    }
    main {
      width: min(920px, calc(100% - 32px));
      margin: 0 auto;
      padding: 36px 0;
    }
    .shell {
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 8px;
      box-shadow: 0 18px 42px rgba(28, 48, 74, 0.10);
      overflow: hidden;
    }
    header {
      padding: 32px;
      border-bottom: 1px solid var(--line);
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 14px;
      margin-bottom: 26px;
    }
    .brand img, .brand-mark {
      width: 44px;
      height: 44px;
      border-radius: 12px;
      border: 1px solid #c9dbf5;
      background: #e9f2ff;
      padding: 8px;
    }
    .brand-mark {
      display: grid;
      place-items: center;
      color: var(--blue);
      font-weight: 800;
      letter-spacing: 0.08em;
    }
    .eyebrow {
      color: var(--blue);
      font-size: 12px;
      font-weight: 800;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      margin: 0 0 8px;
    }
    h1 {
      margin: 0;
      font-size: clamp(34px, 6vw, 56px);
      line-height: 1;
      letter-spacing: 0;
    }
    .summary {
      max-width: 760px;
      margin: 18px 0 0;
      color: var(--muted);
      font-size: 17px;
    }
    .meta {
      margin-top: 16px;
      color: var(--muted);
      font-size: 14px;
    }
    .content {
      display: grid;
      gap: 0;
    }
    section {
      padding: 24px 32px;
      border-bottom: 1px solid var(--line);
    }
    h2 {
      margin: 0 0 10px;
      font-size: 19px;
      letter-spacing: 0;
    }
    ul {
      margin: 0;
      padding-left: 20px;
      color: var(--muted);
    }
    li + li { margin-top: 8px; }
    footer {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      padding: 22px 32px 28px;
      color: var(--muted);
      font-size: 14px;
    }
    a {
      color: var(--blue);
      font-weight: 800;
      text-decoration: none;
    }
    a:hover { color: var(--blue-dark); text-decoration: underline; }
    @media (max-width: 680px) {
      main { width: min(100% - 20px, 680px); padding: 20px 0; }
      header, section, footer { padding-left: 20px; padding-right: 20px; }
    }
  </style>
</head>
<body>
  <main>
    <article class="shell">
      <header>
        <div class="brand">
          ${hasIcon ? '<img src="jasper-pwa-icon.svg" alt="" aria-hidden="true">' : '<div class="brand-mark" aria-hidden="true">J</div>'}
          <div>
            <p class="eyebrow">${escapeHtml(content.eyebrow)}</p>
            <strong>${escapeHtml(page.product)}</strong>
          </div>
        </div>
        <h1>${escapeHtml(pageMeta.title)}</h1>
        <p class="summary">${escapeHtml(content.intro)}</p>
        <div class="meta">Last updated: ${escapeHtml(lastUpdated)} · ${page.policyOnly ? 'Free beta with user-supplied AI access' : `Build audience: ${escapeHtml(page.audience)}`}</div>
        ${page.policyOnly && !page.publication.ownerReviewComplete ? '<p role="status"><strong>Draft for owner review. Publication is blocked until the missing decisions and content review are complete.</strong></p>' : ''}
      </header>
      <div class="content">
        ${sections}
      </div>
      <footer aria-label="Jasper navigation">
        <a href="./index.html">${page.policyOnly ? 'Home' : 'Download'}</a>
        <a href="./${escapeAttribute(page.policyPages.privacy.fileName)}">${escapeHtml(page.policyPages.privacy.label)}</a>
        <a href="./${escapeAttribute(page.policyPages.terms.fileName)}">${escapeHtml(page.policyPages.terms.label)}</a>
        <a href="./${escapeAttribute(page.policyPages.gmailDataUse.fileName)}">${escapeHtml(page.policyPages.gmailDataUse.label)}</a>
        ${page.policyPages.support ? '<a href="./support.html">Support</a>' : ''}
      </footer>
    </article>
  </main>
</body>
</html>
`;
}

function formatPolicyDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Owner decision pending';
  return date.toISOString().slice(0, 10);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttribute(value) {
  return escapeHtml(value);
}
