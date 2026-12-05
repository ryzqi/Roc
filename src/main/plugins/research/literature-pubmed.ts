import {XMLParser} from 'fast-xml-parser';
import {Parser} from 'htmlparser2';
import {z} from 'zod';
import type {ResearchLiterature} from '../../../shared/types';
import {isWellFormedXml} from '../../infrastructure/xml-validation';
import {normalizeResearchDoi, normalizeResearchPmid} from './literature-identity';

const integerText = z.string().regex(/^\d+$/u).transform(Number).pipe(z.number().int().nonnegative().safe());
const searchPayload = z.object({esearchresult: z.object({count: integerText, retstart: integerText, retmax: integerText,
  idlist: z.array(z.string().regex(/^[1-9]\d*$/u)), ERROR: z.never().optional(), errorlist: z.never().optional()})});

/** ESearch's PubMed endpoint exposes only the first 10,000 ranked identifiers. */
export function parsePubmedSearch(payload: unknown, offset: number, limit: number): {count: number; ids: string[]} {
  const value = searchPayload.parse(payload).esearchresult;
  if (value.retstart !== offset || value.retmax > limit || value.idlist.length > value.retmax ||
      value.idlist.length !== Math.min(limit, Math.max(0, Math.min(value.count, 10_000) - offset)) ||
      new Set(value.idlist).size !== value.idlist.length) throw invalid();
  return {count: value.count, ids: value.idlist};
}

const xmlParser = new XMLParser({ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false,
  stopNodes: ['*.ArticleTitle', '*.AbstractText', '*.BookTitle']});

/** Article and book records remain PubMed domain objects; never normalize them as web results. */
export function parsePubmedArticles(xml: string, ids: readonly string[], timestamp: string): ResearchLiterature[] {
  if (!isWellFormedXml(xml)) throw invalid();
  const root = object(object(xmlParser.parse(xml)).PubmedArticleSet);
  const records = new Map<string, ResearchLiterature>();
  const entries = [...array(root.PubmedArticle).map(entry => ({entry: object(entry), book: false})),
    ...array(root.PubmedBookArticle).map(entry => ({entry: object(entry), book: true}))];
  for (const {entry, book} of entries) {
    const citation = object(book ? entry.BookDocument : entry.MedlineCitation);
    const article = book ? citation : object(citation.Article);
    const pmid = normalizeResearchPmid(text(citation.PMID));
    const title = markupText(article.ArticleTitle ?? object(article.Book).BookTitle);
    if (!title || !ids.includes(pmid) || records.has(pmid)) throw invalid();
    const authorLists = array(article.AuthorList).flatMap(list => array(object(list).Author));
    const authors = authorLists.map(value => {
      const author = object(value);
      return text(author.CollectiveName) || [text(author.ForeName) || text(author.Initials), text(author.LastName)].filter(Boolean).join(' ');
    }).filter(Boolean);
    const abstract = array(object(article.Abstract).AbstractText).map(value => {
      const body = markupText(value);
      const label = text(object(value)['@_Label']);
      return label && body ? `${label}: ${body}` : body;
    }).filter(Boolean).join('\n\n') || null;
    const pubDate = object(book ? object(article.Book).PubDate : object(object(article.Journal).JournalIssue).PubDate);
    const yearText = text(pubDate.Year) || text(pubDate.MedlineDate) || text(object(array(article.ArticleDate)[0]).Year);
    const year = /(?:^|\D)([12]\d{3})(?:\D|$)/u.exec(yearText);
    const data = object(book ? entry.PubmedBookData : entry.PubmedData);
    const articleIds = array(object(data.ArticleIdList).ArticleId).map(object);
    const doiText = text(articleIds.find(id => text(id['@_IdType']) === 'doi')) ||
      text(array(article.ELocationID).map(object).find(id => text(id['@_EIdType']) === 'doi'));
    // Keep the existing PubMed observation identity across the EBI -> NCBI transport change.
    records.set(pmid, {id: `pubmed:MED:${pmid}`, source: 'pubmed', externalId: pmid,
      doi: doiText ? normalizeResearchDoi(doiText) : null, title, authors, abstract,
      publishedYear: year === null ? null : Number(year[1]), citationCount: null,
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
      // A PMC identifier alone does not attest an open-access license.
      openAccessUrl: null, importedAt: timestamp, updatedAt: timestamp});
  }
  if (records.size !== ids.length) throw invalid();
  return ids.map(id => records.get(id)!);
}

function invalid(): Error { return new Error('literature_provider_response_invalid'); }
function array(value: unknown): unknown[] { return value === undefined ? [] : Array.isArray(value) ? value : [value]; }
function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : typeof value === 'object' ? text(object(value)['#text']) : '';
}
function markupText(value: unknown): string {
  const chunks: string[] = [];
  const parser = new Parser({ontext: part => chunks.push(part)}, {xmlMode: true, decodeEntities: true});
  parser.end(text(value));
  return chunks.join('').replace(/\s+/gu, ' ').trim();
}
