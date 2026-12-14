import type { ReactNode } from 'react';

import styles from './table.module.css';

export interface TableColumn {
  /** A name of the column that does not change, for React. */
  readonly key: string;
  /** What the header of the column says. */
  readonly header: string;
}

export interface TableRow {
  readonly key: string;
  /** One cell per column, by the key of the column. The first column is the header of the row. */
  readonly cells: Readonly<Record<string, ReactNode>>;
}

export interface TableProps {
  /** What the table is, said before its rows: a table has a caption. */
  readonly caption: string;
  readonly columns: readonly TableColumn[];
  readonly rows: readonly TableRow[];
}

/**
 * A table of data, read only: a caption, a header for every column and for
 * every row, so that a cell is announced with both.
 */
export function Table({ caption, columns, rows }: TableProps) {
  return (
    <table className={styles['table']}>
      <caption className={styles['caption']}>{caption}</caption>
      <thead>
        <tr>
          {columns.map((column) => (
            <th key={column.key} scope="col">
              {column.header}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.key}>
            {columns.map((column, index) =>
              index === 0 ? (
                <th key={column.key} scope="row">
                  {row.cells[column.key]}
                </th>
              ) : (
                <td key={column.key}>{row.cells[column.key]}</td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
