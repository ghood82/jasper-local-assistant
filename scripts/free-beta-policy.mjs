import { createHash } from 'node:crypto';
import { renderPolicyHtml } from './policy-html.mjs';

const identityPlaceholder = /\b(?:TODO|TBD|TBA|pending|unassigned|unknown|REPLACE_ME|YOUR[-_ ]|example\.(?:com|org)|[a-z0-9.-]+\.invalid\b)|^n\/a$/i;

// Public text only. Never serialize the input object: owner files may contain
// unrelated private notes. Approval is an owner attestation, not authentication.
export function buildFreeBetaPolicyDraft(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Policy owner configuration must be an object.');
  const generatedAt = new Date();
  const fields = {
    operator: 'Legal operator name',
    publicBaseUrl: 'Jasper-controlled HTTPS homepage base URL',
    supportEmail: 'Monitored support email',
    privacyEmail: 'Monitored privacy/deletion email',
    audience: 'Invited beta audience and geographic eligibility',
    supportedMacs: 'Tested CPU and macOS support range',
    supportAvailability: 'Support coverage and response policy',
    supportRetention: 'Support records retention and deletion policy',
    websiteDataUse: 'Hosting logs, analytics, recipients and retention policy',
    effectiveDate: 'Policy effective date (YYYY-MM-DD)',
  };
  const values = {};
  const blockers = [];
  for (const [name, label] of Object.entries(fields)) {
    const value = typeof input[name] === 'string' ? input[name].trim() : '';
    const identity = ['operator', 'publicBaseUrl', 'supportEmail', 'privacyEmail', 'effectiveDate'].includes(name);
    const placeholder = value.match(identity
      ? identityPlaceholder
      : /^(?:TODO|TBD|TBA|pending|unassigned|unknown|REPLACE_ME|n\/a|YOUR[-_ ].*)[.!]?$/i);
    const absent = !value || Boolean(placeholder);
    if (absent) blockers.push(`${label} requires owner input${placeholder ? ` (placeholder: ${placeholder[0]})` : ''}.`);
    values[name] = absent ? `Owner decision pending: ${label}.` : value;
  }
  try {
    const url = new URL(values.publicBaseUrl);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !url.hostname.includes('.') || /^(localhost|127\.)/.test(url.hostname)) throw new Error();
  } catch { blockers.push('Homepage must be a public HTTPS URL without credentials, query or fragment.'); }
  for (const key of ['supportEmail', 'privacyEmail']) {
    if (!/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(values[key])) blockers.push(`${fields[key]} must be a valid contact address.`);
  }
  const effectiveDate = new Date(values.effectiveDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.effectiveDate) || !Number.isFinite(effectiveDate.getTime()) || effectiveDate.toISOString().slice(0, 10) !== values.effectiveDate) {
    blockers.push('A valid effective date is required.');
  }
  const section = (title, ...items) => ({ title, items });
  const policyContent = {
    home: {
      eyebrow: 'Jasper for Mac',
      intro: 'Jasper is a Mac assistant for conversation, local memory and approved work in connected tools. The first release is a free beta with AI access supplied by each user. This site provides product information and policy notices; no app download is offered here.',
      sections: [
        section('Free beta', 'Jasper does not charge a subscription for this beta. You supply your own supported AI provider account or API key and pay any provider charges. A consumer chat subscription does not necessarily include API access.', values.audience, values.supportedMacs),
        section('What to expect', 'The release feature list and supported provider routes will accompany the approved installer. A feature appearing in development code does not establish public availability.', 'Optional connections require setup and permission. Google/Gmail availability depends on the published release audience and applicable Google review; this page does not announce verification.', 'Experimental Barehands gesture control is excluded from public packages. Paid plans, Jasper-hosted AI access and a public mobile release are outside this beta contract.'),
        section('Ownership and contact', `Operator: ${values.operator}`, `Homepage: ${values.publicBaseUrl}`, `Support: ${values.supportEmail}`, `Privacy and deletion requests: ${values.privacyEmail}`),
      ],
    },
    privacy: {
      eyebrow: 'Data and privacy',
      intro: 'Jasper stores its application state and memory on your Mac. Local storage does not mean that all processing stays on your Mac: features you enable may send relevant content to the provider or connector you choose.',
      sections: [
        section('Operator and scope', `Operator: ${values.operator}`, `Effective date: ${values.effectiveDate}`, values.audience, `Privacy contact: ${values.privacyEmail}`),
        section('Local data', 'Local data may include conversations, memories and indexes, imported connector content, workflow state, logs, screenshots or recordings you create, preferences and credentials.', 'Provider keys use Jasper’s supported credential storage on the Mac. Gmail tokens and connector credentials have their own local stores. This notice does not claim every local store is encrypted.', 'Retention depends on the feature and user controls. Local diagnostic bundles remain until removed. Reset-to-archive preserves copies; an archive is not permanent deletion. Review the data inventory and retained copies before uninstalling.'),
        section('Connected services', 'Enabled model features may send prompts, audio, images, documents, email context or transcripts needed for the requested work to your selected provider. Wave and other enabled connectors exchange data with their respective services.', 'Provider account terms, retention, billing and privacy policies apply. Check them before connecting. Jasper cannot delete copies held by a provider or by your operating-system backups.', 'Microphone, camera, screen/app context and external actions require their applicable controls and permissions. You can stop capture, disable a connection and revoke provider access. Background features you explicitly enable may continue until stopped or their configured limit is reached.'),
        section('Diagnostics and support', 'Creating a support bundle saves a local status file and opens it for inspection. It does not submit a support request or upload that file. Default support collection skips deeper connection setup probes (Messages, Teams and Gmail).', 'Review the entire file before sharing. Remove private paths, endpoint names or other details you do not want to disclose. Do not attach keys, tokens, raw logs, screenshots, mailbox content or memory archives.', `Support contact: ${values.supportEmail}`, values.supportRetention),
        section('Website data', values.websiteDataUse),
        section('Export, disconnect and deletion', 'Use the memory export and data-inventory controls to inspect and retain your data. Disconnecting an account stops use of its connection; revoke access in that provider’s account settings as well.', 'Reset-to-archive and deleting the app are not promises of permanent deletion. Check local archives, credentials, caches and backups separately, using the release’s verified removal instructions.', `For a copy or deletion of data you intentionally sent to Jasper support, contact ${values.privacyEmail}.`, values.supportRetention),
      ],
    },
    terms: {
      eyebrow: 'Free beta terms',
      intro: 'These terms describe a free evaluation release of Jasper for Mac for the audience below.',
      sections: [
        section('Provider and audience', `Operator: ${values.operator}`, values.audience, `Effective date: ${values.effectiveDate}`),
        section('Cost and access', 'There is no Jasper subscription charge for this beta. Bring your own supported AI access. You remain responsible for provider usage charges, limits and account eligibility.', 'No unlimited AI allowance, future free plan, service availability or compatibility beyond the published support matrix is promised.', values.supportedMacs),
        section('Evaluation use', 'Use only accounts, devices and data you are authorized to connect. Review generated output and proposed external actions before relying on them.', 'Beta software may contain errors. Keep copies of important work and review the release notes and recovery instructions before updating.', 'The beta may change or end. Any future paid offering requires a separate explicit agreement; this beta does not enroll you in billing.'),
        section('Permissions and connected services', 'Enabled features may send necessary content to your selected providers. Read the privacy and Gmail data-use notices and provider terms before connecting.', 'You control permitted capabilities and can disconnect services or stop capture. Existing provider-side records and backups are not erased by uninstalling Jasper.'),
        section('Support', `Support: ${values.supportEmail}`, values.supportAvailability, 'Support does not require you to send credentials or personal content. Start with version, platform, short reproduction steps and the visible error.'),
      ],
    },
    gmailDataUse: {
      eyebrow: 'Google and Gmail data use',
      intro: 'Gmail connects only after you start the connection and approve Google consent. Public access is not announced by these policy pages. The release must use the approved Jasper-owned client and complete the requirements applicable to its scopes, audience and data flow.',
      sections: [
        section('Scope and feature review', 'The current integration requests gmail.readonly for message lookup and summaries; gmail.modify for labels and message state; gmail.compose for drafts; gmail.send for sending. Each is under https://www.googleapis.com/auth/.', 'The owner must verify the final consent screen and choose the narrowest scopes required by the shipped features. A policy draft is not a scope approval or a Google verification result.'),
        section('Processing and storage', 'Message metadata and content support requested summaries, triage, drafts and approved mailbox actions. Enabled AI workflows may send relevant Gmail context to your connected model provider.', 'OAuth tokens and Gmail-derived working context may be retained in local Jasper stores, memory, task state and logs needed by the enabled feature. Reset-to-archive keeps local copies.', 'No advertising or sale of Gmail data is part of this free-beta product contract. The owner must review every recipient and applicable Google data-use restriction before enabling public Gmail workflows.'),
        section('Control and support', 'Disconnect Gmail in Jasper, revoke access in Google Account permissions, and follow the release’s local-data removal instructions. Disconnecting is not the same as deleting all derived memories or archives.', 'Do not send mailbox content, authorization codes or tokens to support. Share only the status details needed for the reported issue.', `Data questions and deletion requests: ${values.privacyEmail}`, values.supportRetention),
      ],
    },
    support: {
      eyebrow: 'Help with Jasper',
      intro: 'Start with the app version, your Mac model and macOS version, the feature involved, and what happened. You do not need to send private content to report a problem.',
      sections: [
        section('Contact', `Support: ${values.supportEmail}`, values.supportAvailability, `Privacy or deletion: ${values.privacyEmail}`),
        section('First checks', 'If a provider is unavailable, check the selected provider and its access or quota status. Stop voice and retry after the connection is restored.', 'If a permission was denied, use Jasper’s setup guidance and macOS settings to grant only the permission you need. Optional features can stay disconnected.', 'If data appears missing, stop changes and keep the existing vault and archives. Do not reset, reinstall or restore an old backup over newer work while investigating.'),
        section('Share diagnostics deliberately', 'In setup or the Trust Center, choose Create local diagnostics. Jasper saves a local status file and opens it for you to inspect; it is not uploaded.', 'Check every section before manually attaching it to a support request. Prefer a short error and reproduction first. Remove private folder names and endpoint details.', 'Never include provider keys, OAuth tokens, mailbox content, screenshots with personal data or full vaults. Cancel sharing simply by closing the local preview.', values.supportRetention),
        section('Safety problems', 'Stop the affected action or capture. Use the local kill switch if needed. Preserve your data; report the app version and a short description through the support contact.', 'For credentials you believe were exposed, use the provider’s own account controls to revoke them. Do not send those credentials to support.'),
      ],
    },
  };
  const policyPages = Object.fromEntries(Object.entries({ home: ['index.html', 'Home'], privacy: ['privacy.html', 'Privacy'], terms: ['terms.html', 'Terms'], gmailDataUse: ['gmail-data-use.html', 'Gmail Data Use'], support: ['support.html', 'Support'] })
    .map(([key, [fileName, label]]) => [key, { fileName, label, title: key === 'home' ? 'Jasper free beta' : `Jasper ${label}` }]));
  const effectiveDateLabel = /^\d{4}-\d{2}-\d{2}$/.test(values.effectiveDate) && Number.isFinite(effectiveDate.getTime()) ? values.effectiveDate : '';
  // Hash both exact draft and publishable HTML, including chrome, escaping,
  // navigation and publication markers. No timestamp or private owner notes.
  const renderedFiles = Object.entries(policyContent).map(([key, content]) => {
    const page = { policyOnly: true, product: 'Jasper free beta', audience: 'free-beta-byok',
      effectiveDate: effectiveDateLabel, generatedAt: '', policyPages };
    const digest = ownerReviewComplete => createHash('sha256').update(renderPolicyHtml({ ...page,
      publication: { ownerReviewComplete } }, false, { ...content, key })).digest('hex');
    return { fileName: policyPages[key].fileName, draftSha256: digest(false), publicationSha256: digest(true) };
  });
  const contentSha256 = createHash('sha256').update(JSON.stringify({ schema: 2, values, renderedFiles })).digest('hex');
  const review = input.review || {};
  const approvedAtMs = typeof review.approvedAt === 'string' ? Date.parse(review.approvedAt) : NaN;
  const ownerAttested = typeof review.approvedBy === 'string' && review.approvedBy.trim().length > 0
    && !identityPlaceholder.test(review.approvedBy.trim())
    && /^\d{4}-\d{2}-\d{2}T/.test(review.approvedAt || '') && Number.isFinite(approvedAtMs) && approvedAtMs <= generatedAt.getTime()
    && review.contentSha256 === contentSha256;
  if (!ownerAttested) blockers.push('Owner/legal review of this exact content digest is missing or stale.');
  return {
    schema: 'jasper.policyPages.v1', policyOnly: true, product: 'Jasper free beta', audience: 'free-beta-byok',
    generatedAt: generatedAt.toISOString(), effectiveDate: effectiveDateLabel, policyPages, policyContent,
    ready: { controlledAlphaAutomatedReady: false, paidBetaReady: false, publicBetaReady: false },
    publication: {
      ownerReviewComplete: blockers.length === 0, contentSha256, renderedFiles, blockers,
      appReleaseApproved: false, hostedVerified: false,
      note: 'Owner attestation is recorded locally. Hosting requires separate authorization and exact-page verification; it never approves app release or Google verification.',
    },
  };
}
