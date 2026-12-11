import path from 'node:path';
import { shellMinimalEnv } from '../security/subprocessEnv.mjs';

const word = ['com.microsoft.Word', 'com.apple.iWork.Pages', 'com.apple.TextEdit'];
const sheet = ['com.microsoft.Excel', 'com.apple.iWork.Numbers', 'com.apple.TextEdit'];
const viewers = {
  '.docx': word, '.doc': word, '.odt': word, '.rtf': ['com.apple.TextEdit', ...word.slice(0, 2)],
  '.pdf': ['com.apple.Preview', 'com.adobe.Reader'], '.csv': sheet, '.tsv': sheet,
  '.txt': ['com.apple.TextEdit'], '.md': ['com.apple.TextEdit'], '.markdown': ['com.apple.TextEdit'],
};

export async function openDocument(file, run) {
  const apps = viewers[path.extname(file).toLowerCase()];
  if (!apps) throw new Error('Choose a Word, PDF, text, CSV or RTF document.');
  const options = { timeout: 10000, env: shellMinimalEnv() };
  for (const app of apps) {
    try {
      await run('/usr/bin/open', ['-b', app, file], options);
      return app;
    } catch (error) {
      if (!/unable to find application|application not found|LSApplicationNotFound|no application knows|10814/i.test(String(error.stderr || error.message))) throw error;
    }
  }
  throw new Error('No supported document viewer is installed for this file.');
}
