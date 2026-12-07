// Instructional .env.example and setup-guide values (your_..._here, optionally
// behind a vendor prefix such as wave_mcp_your_token_here) are not provider
// configuration. They are short (30 characters at most), so longer values skip
// the pattern, which backtracks quadratically on long crafted input.
const MAX_PLACEHOLDER_LENGTH = 128;
export function normalizeProviderSetupValue(value) {
  const normalized = String(value || '').trim();
  return normalized.length <= MAX_PLACEHOLDER_LENGTH
    && /^(?:[a-z0-9]+[_-])*your[_-][a-z0-9_-]+[_-]here$/i.test(normalized) ? '' : normalized;
}
