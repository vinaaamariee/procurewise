import Table from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableHeader from "@tiptap/extension-table-header";
import TableCell from "@tiptap/extension-table-cell";
import TextAlign from "@tiptap/extension-text-align";

/**
 * Extended TableCell & TableHeader that persist a `backgroundColor` attribute
 * so users can shade cells/headers just like Microsoft Word, synced over Yjs
 * and preserved in Version History snapshots and PDF prints.
 */
const backgroundColorAttribute = {
  backgroundColor: {
    default: null,
    parseHTML: (element: HTMLElement) => element.style.backgroundColor || null,
    renderHTML: (attributes: { backgroundColor?: string | null }) => {
      if (!attributes.backgroundColor) return {};
      return { style: `background-color: ${attributes.backgroundColor}` };
    },
  },
};

export const StyledTableCell = TableCell.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...backgroundColorAttribute,
    };
  },
});

export const StyledTableHeader = TableHeader.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      ...backgroundColorAttribute,
    };
  },
});

export function getCollabTableExtensions(resizable = true) {
  return [
    TextAlign.configure({
      types: ["heading", "paragraph"],
    }),
    Table.configure({
      resizable,
      allowTableNodeSelection: true,
    }),
    TableRow,
    StyledTableHeader,
    StyledTableCell,
  ];
}

export const CELL_SHADING_SWATCHES = [
  { label: "Clear Shading", value: null, preview: "#ffffff" },
  { label: "Light Gray", value: "#f1f5f9", preview: "#f1f5f9" },
  { label: "BSC Rose Tint", value: "#fff1f2", preview: "#ffe4e6" },
  { label: "Soft Amber", value: "#fef3c7", preview: "#fef3c7" },
  { label: "Soft Green", value: "#dcfce7", preview: "#dcfce7" },
  { label: "Soft Blue", value: "#dbeafe", preview: "#dbeafe" },
] as const;
