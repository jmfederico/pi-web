/** Base theme owns shared presentation; components retain behavior. */
import formattedTextCss from "./formattedText.css?inline";
import markdownContentCss from "./markdownContent.css?inline";
import { baseThemeStyles } from "./styles";

export const formattedTextStyles = baseThemeStyles(formattedTextCss);
export const markdownContentStyles = baseThemeStyles(markdownContentCss);
