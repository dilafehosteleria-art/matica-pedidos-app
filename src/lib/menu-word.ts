import { Document, HeadingLevel, Paragraph, TextRun } from "docx";

type MenuForWord = {
  date: string;
  first_courses: readonly string[];
  second_courses: readonly string[];
};

export const menuWordFilename = (date: string) => `matica-menu-${date}.docx`;

export function createMenuWord({ date, first_courses, second_courses }: MenuForWord) {
  const [year, month, day] = date.split("-");
  const courseSection = (label: string, courses: readonly string[]) => [
    new Paragraph({ text: label, heading: HeadingLevel.HEADING_1, keepNext: true }),
    ...courses.map((course) => new Paragraph({ text: course.trim(), keepLines: true }))
  ];

  return new Document({
    title: "Matica · Menú del día",
    styles: {
      default: {
        document: {
          run: { font: "Calibri", size: 24, language: { value: "es-ES" } },
          paragraph: { spacing: { after: 100 } }
        }
      }
    },
    sections: [{
      properties: {
        page: {
          size: { width: 11906, height: 16838 },
          margin: { top: 1020, bottom: 1020, left: 1020, right: 1020 }
        }
      },
      children: [
        new Paragraph({ text: "Matica" }),
        new Paragraph({ text: "Menú del día", heading: HeadingLevel.TITLE }),
        new Paragraph({ children: [new TextRun({ text: `${day}/${month}/${year}`, bold: true })] }),
        ...courseSection("Primeros", first_courses),
        ...courseSection("Segundos", second_courses),
        new Paragraph({})
      ]
    }]
  });
}
