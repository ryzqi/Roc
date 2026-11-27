import {Check, Copy} from 'lucide-react';
import {IconTransition} from './IconTransition';
import './copy-feedback-icon.css';

/** Both glyphs occupy one stable slot; feedback follows the clipboard receipt. */
export function CopyFeedbackIcon({copied, size = 14}: {copied: boolean; size?: number}): React.JSX.Element {
  return <IconTransition identity={copied ? 'copied' : 'copy'} size={size} className="copy-feedback-icon"
    glyphClassName={copied ? 'copy-feedback-icon__check' : 'copy-feedback-icon__copy'}>
    {copied ? <Check size={size}/> : <Copy size={size}/>}
  </IconTransition>;
}
