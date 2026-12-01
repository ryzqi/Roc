import {SyntaxValidator} from 'fast-xml-validator';

/** Keep parser-facing validation boolean; the standalone validator throws on malformed XML. */
export function isWellFormedXml(xml: string): boolean {
  try {
    SyntaxValidator.validate(xml, {multipleRoots: false});
    return true;
  } catch {
    return false;
  }
}
