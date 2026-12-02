import {DesktopIcon} from './DesktopIcon';
import {Check} from 'reicon-react/icons/Check';
import {Copy} from 'reicon-react/icons/Copy';
import {IconTransition} from './IconTransition';
import './copy-feedback-icon.css';

/** Both glyphs occupy one stable slot; feedback follows the clipboard receipt. */
export function CopyFeedbackIcon({copied}: {copied: boolean}): React.JSX.Element {
  return <IconTransition identity={copied ? 'copied' : 'copy'} className="copy-feedback-icon"
    glyphClassName={copied ? 'copy-feedback-icon__check' : 'copy-feedback-icon__copy'}>
    {copied ? <DesktopIcon glyph={Check}/> : <DesktopIcon glyph={Copy}/>}
  </IconTransition>;
}
