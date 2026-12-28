import type { ExtensionDescriptor } from '../../contracts/src/local-extensions.ts';

interface Edition { descriptor: ExtensionDescriptor; instructions: string }
interface DocumentMatch { title: string; body: string; score: number; firstWord?: string }
interface QueryTerm { word: string; pattern: RegExp }

const budget = 48 * 1024;
const introduction = 'Procedimientos locales habilitados por el usuario para este encargo. Úsalos cuando sean pertinentes y dentro de los permisos del encargo.';
const words = /[\p{L}\p{N}\p{M}]+/gu;
const stop = new Set('a al algo algunas algunos con como cual de del el en es esta este la las lo los me mi para por que se sin son su un una uno usa usar y skill skills plugin plugins the an and for from how in is of on or to use with'.split(' '));
const fold = (text: string) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const phrase = (text: string) => (fold(text).match(words) ?? []).join(' ');
const heading = (edition: Edition) => '# ' + edition.descriptor.name + ' (' + edition.descriptor.kind + ')\n';
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

function matchTerms(text: string, terms: QueryTerm[]): { count: number; firstWord?: string } {
  let count = 0;
  let firstWord: string | undefined;
  let first = Infinity;
  const normalized = terms.length ? fold(text) : '';
  for (const term of terms) {
    const match = term.pattern.exec(normalized);
    if (!match) continue;
    count++;
    if (match.index < first) { first = match.index; firstWord = term.word; }
  }
  return { count, firstWord };
}

/** Discovery stores the original Markdown under one level-two file heading per document. */
export function splitDocuments(edition: { descriptor: Pick<ExtensionDescriptor, 'kind' | 'name'>; instructions: string }): { title: string; body: string }[] {
  const text = edition.instructions;
  const result: { title: string; body: string }[] = [];
  let title = edition.descriptor.kind === 'skill' ? 'SKILL.md' : edition.descriptor.name;
  let start = 0;
  function append(end: number) {
    const body = text.slice(start, end).trim();
    if (body) result.push({ title, body });
  }
  for (const match of text.matchAll(/^## ([^\r\n]{1,512}\.md)[ \t]*\r?\n/gim)) {
    if (edition.descriptor.kind === 'skill' && !/^(SKILL\.md|references\/)/i.test(match[1]!)) continue;
    append(match.index);
    title = match[1]!;
    start = match.index + match[0].length;
  }
  append(text.length);
  return result;
}

function documents(edition: Edition, terms: QueryTerm[]): DocumentMatch[] {
  return splitDocuments(edition).map(({ title, body }) => {
    const { count, firstWord } = matchTerms(body, terms);
    return { title, body, score: 3 * matchTerms(title, terms).count + count, firstWord };
  });
}

function utf8Prefix(text: string, limit: number): string {
  if (limit <= 0) return '';
  // Each UTF-16 code unit needs at least one UTF-8 byte. Avoid encoding an entire large attachment for an excerpt.
  const buf = Buffer.from(text.slice(0, limit + 1).toWellFormed());
  if (buf.length <= limit) return text;
  let end = limit;
  while ((buf[end]! & 0xC0) === 0x80) end--;
  return buf.subarray(0, end).toString('utf8');
}

function excerpt(doc: DocumentMatch, limit: number, keepOpening: boolean): string {
  if (bytes(doc.body) <= limit) return doc.body;
  const marker = '\n[…]\n';
  const available = limit - bytes(marker) * 2;
  if (available < 64) return utf8Prefix(doc.body, Math.max(0, limit - bytes(marker))) + marker;
  const prefix = utf8Prefix(doc.body, limit - bytes(marker));
  if (!doc.firstWord) return prefix + marker;
  // Compatibility folding can change character offsets. Locate the matched word in the original excerpt.
  let offset = -1;
  for (const match of doc.body.matchAll(words)) {
    if (match[0].length <= 128 && fold(match[0]) === doc.firstWord) { offset = match.index; break; }
  }
  if (offset < 0 || offset + doc.firstWord.length <= prefix.length) return prefix + marker;
  const opening = utf8Prefix(doc.body, keepOpening ? Math.floor(available / 2) : 0);
  const tailBudget = available - bytes(opening);
  const leadIn = Math.min(100, Math.floor(tailBudget / 8));
  let start = Math.max(opening.length, offset - leadIn);
  const unit = doc.body.charCodeAt(start);
  if (start && unit >= 0xDC00 && unit <= 0xDFFF) start--;
  const tail = doc.body.slice(start);
  const segment = utf8Prefix(tail, tailBudget);
  return opening + marker + segment + (segment.length < tail.length ? marker : '');
}

function rankEdition(edition: Edition, query: string, slashNames: Set<string>, terms: QueryTerm[]) {
  const name = phrase(edition.descriptor.name);
  const explicit = slashNames.has(name) ? 2 : name && query.includes(' ' + name + ' ') ? 1 : 0;
  const metadata = 3 * matchTerms(edition.descriptor.name, terms).count + matchTerms(edition.descriptor.description, terms).count;
  const docs = documents(edition, terms).sort((a, b) => b.score - a.score);
  return { edition, explicit, metadata, docs, content: docs[0]?.score ?? 0 };
}

function renderEdition(entry: ReturnType<typeof rankEdition>, limit: number): string {
  const { edition, docs } = entry;
  const main = edition.descriptor.kind === 'skill' ? docs.find(d => /^SKILL\.md$/i.test(d.title)) ?? docs[0] : docs[0];
  if (!main) return '';
  const relevant = docs.filter(d => d !== main && d.score > 0);
  let result = heading(edition);
  const ordered = [main, ...relevant];
  for (let i = 0; i < ordered.length; i++) {
    const doc = ordered[i]!;
    const label = (i ? '\n\n' : '') + '## ' + doc.title + '\n';
    const remaining = limit - bytes(result) - bytes(label);
    if (remaining < 96) break;
    // Reserve space for the matching reference. The main procedure always appears first.
    const share = i === ordered.length - 1 ? remaining : i === 0 ? Math.ceil(remaining / 2) : Math.ceil(remaining / (ordered.length - i));
    result += label + excerpt(doc, share, i === 0);
  }
  return result;
}

export function selectExtensionInstructions(available: readonly Edition[], query: string): string {
  const editions = available.filter(e => e.descriptor.capability !== 'text-v1');
  if (!editions.length) return '';
  let total = bytes(introduction);
  for (const edition of editions) {
    total += 2 + bytes(heading(edition)) + bytes(edition.instructions);
    if (total > budget) break;
  }
  if (total <= budget) return [introduction, ...editions.map(e => heading(e) + e.instructions)].join('\n\n');

  const normalized = ' ' + phrase(query) + ' ';
  const slashNames = new Set([...query.matchAll(/(?:^|[\s(,])[/\$]([\p{L}\p{M}\p{N}_.-]+)/gu)].map(m => phrase(m[1]!)));
  const terms = new Set<string>();
  for (const token of normalized.trim().split(/ +/)) {
    if (token.length > 1 && token.length <= 128 && !stop.has(token)) terms.add(token);
    if (terms.size >= 96) break;
  }
  // Tokens consist exclusively of normalized Unicode letters and digits. Search each body once per distinct word.
  const queryTerms = [...terms].map(word => ({ word, pattern: new RegExp('(?<![\\p{L}\\p{N}])' + word + '(?![\\p{L}\\p{N}])', 'u') }));
  const ranked = editions.map(e => rankEdition(e, normalized, slashNames, queryTerms))
    .sort((a, b) => b.explicit - a.explicit || b.metadata - a.metadata || b.content - a.content ||
      a.edition.descriptor.name.localeCompare(b.edition.descriptor.name, 'es') || a.edition.descriptor.id.localeCompare(b.edition.descriptor.id));
  const relevant = ranked.filter(e => e.explicit || e.metadata || e.content);
  // Reserve room for a useful excerpt of every named item before adding weaker matches.
  const explicitCount = relevant.filter(e => e.explicit).length;
  const selected = relevant.slice(0, Math.min(40, Math.max(8, explicitCount)));
  const names: string[] = [];
  let indexBytes = 0;
  for (const { edition } of ranked) {
    const name = edition.descriptor.name + ' (' + edition.descriptor.kind + ')';
    indexBytes += bytes(name) + (names.length ? bytes(' · ') : 0);
    if (indexBytes > budget / 4) break;
    names.push(name);
  }
  let output = introduction + '\n\nSe incluye texto de ' + selected.length + ' de ' + editions.length + ' extensiones para este mensaje. ' +
    'La selección cabe en 48 KiB. […] marca un extracto. Menciona una extensión por nombre para priorizarla.' +
    '\n\nNombres disponibles en este alcance (' + names.length + ' de ' + editions.length + ')\n' + names.join(' · ');
  const weights = selected.map(entry => entry.explicit ? 5 : entry.metadata ? 2 : 1);
  let remainingWeight = weights.reduce((sum, weight) => sum + weight, 0);
  for (let i = 0; i < selected.length; i++) {
    const weight = weights[i]!;
    const share = Math.floor((budget - bytes(output) - 2 * (selected.length - i)) * weight / remainingWeight);
    output += '\n\n' + utf8Prefix(renderEdition(selected[i]!, share), share);
    remainingWeight -= weight;
  }
  return output;
}
