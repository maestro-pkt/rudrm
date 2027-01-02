/**
 * @module utils/ribbon-icons
 * The ribbon's icons (Microsoft's Fluent set, MIT), as SVG source: only those named here are built
 * into the page. Called by: components/EditorRibbon.vue.
 */
import bold from "@fluentui/svg-icons/icons/text_bold_20_regular.svg?raw";
import italic from "@fluentui/svg-icons/icons/text_italic_20_regular.svg?raw";
import underline from "@fluentui/svg-icons/icons/text_underline_20_regular.svg?raw";
import strike from "@fluentui/svg-icons/icons/text_strikethrough_20_regular.svg?raw";
import code from "@fluentui/svg-icons/icons/code_20_regular.svg?raw";
import subscript from "@fluentui/svg-icons/icons/text_subscript_20_regular.svg?raw";
import superscript from "@fluentui/svg-icons/icons/text_superscript_20_regular.svg?raw";
import clear from "@fluentui/svg-icons/icons/text_clear_formatting_20_regular.svg?raw";
import left from "@fluentui/svg-icons/icons/text_align_left_20_regular.svg?raw";
import center from "@fluentui/svg-icons/icons/text_align_center_20_regular.svg?raw";
import right from "@fluentui/svg-icons/icons/text_align_right_20_regular.svg?raw";
import justify from "@fluentui/svg-icons/icons/text_align_justify_20_regular.svg?raw";
import outdent from "@fluentui/svg-icons/icons/text_indent_decrease_ltr_20_regular.svg?raw";
import indent from "@fluentui/svg-icons/icons/text_indent_increase_ltr_20_regular.svg?raw";
import bullets from "@fluentui/svg-icons/icons/text_bullet_list_ltr_20_regular.svg?raw";
import numbers from "@fluentui/svg-icons/icons/text_number_list_ltr_20_regular.svg?raw";
import tasks from "@fluentui/svg-icons/icons/task_list_ltr_20_regular.svg?raw";
import quote from "@fluentui/svg-icons/icons/text_quote_20_regular.svg?raw";
import codeBlock from "@fluentui/svg-icons/icons/code_block_20_regular.svg?raw";
import textColor from "@fluentui/svg-icons/icons/text_color_20_regular.svg?raw";
import highlight from "@fluentui/svg-icons/icons/highlight_20_regular.svg?raw";
import undo from "@fluentui/svg-icons/icons/arrow_undo_20_regular.svg?raw";
import redo from "@fluentui/svg-icons/icons/arrow_redo_20_regular.svg?raw";
import table from "@fluentui/svg-icons/icons/table_24_regular.svg?raw";
import image from "@fluentui/svg-icons/icons/image_24_regular.svg?raw";
import link from "@fluentui/svg-icons/icons/link_24_regular.svg?raw";
import diagram from "@fluentui/svg-icons/icons/flowchart_24_regular.svg?raw";
import music from "@fluentui/svg-icons/icons/music_note_2_24_regular.svg?raw";
import footnote from "@fluentui/svg-icons/icons/text_footnote_24_regular.svg?raw";
import pageBreak from "@fluentui/svg-icons/icons/document_page_break_24_regular.svg?raw";
import rowAdd from "@fluentui/svg-icons/icons/table_insert_row_24_regular.svg?raw";
import rowDelete from "@fluentui/svg-icons/icons/table_delete_row_24_regular.svg?raw";
import columnAdd from "@fluentui/svg-icons/icons/table_insert_column_24_regular.svg?raw";
import columnDelete from "@fluentui/svg-icons/icons/table_delete_column_24_regular.svg?raw";
import widen from "@fluentui/svg-icons/icons/arrow_maximize_20_regular.svg?raw";
import narrow from "@fluentui/svg-icons/icons/arrow_minimize_20_regular.svg?raw";
import merge from "@fluentui/svg-icons/icons/table_cells_merge_24_regular.svg?raw";
import tableDelete from "@fluentui/svg-icons/icons/table_dismiss_24_regular.svg?raw";

export const ICONS = {
  widen,
  narrow,
  bold,
  italic,
  underline,
  strike,
  code,
  subscript,
  superscript,
  clear,
  left,
  center,
  right,
  justify,
  outdent,
  indent,
  bullets,
  numbers,
  tasks,
  quote,
  codeBlock,
  textColor,
  highlight,
  undo,
  redo,
  table,
  image,
  link,
  music,
  diagram,
  footnote,
  pageBreak,
  rowAdd,
  rowDelete,
  columnAdd,
  columnDelete,
  merge,
  tableDelete,
};
export type IconName = keyof typeof ICONS;
