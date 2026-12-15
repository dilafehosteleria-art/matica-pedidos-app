"use client";

import { AlertCircle, FileDown, Loader2, Printer, Save } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { AdminGate } from "./AdminGate";
import { arrayToLines, linesToArray, toDateInputValue } from "@/lib/format";
import { CUSTOM_SALAD_CHOICE_LABEL, isCustomSaladChoice, normalizeMenuSaladChoice } from "@/lib/salad-config";
import type { DailyMenu, DailyMenuCourse } from "@/lib/types";

type MenuForm = {
  date: string;
  first_courses: string[];
  second_courses: string[];
  drinks: string;
  desserts: string;
  active: boolean;
};

const FIRST_COURSE_FIELD_COUNT = 4;
const SECOND_COURSE_FIELD_COUNT = 3;

function courseName(course: DailyMenuCourse) {
  return typeof course === "string" ? course.trim() : course.name.trim();
}

function courseFields(courses: string[], count: number) {
  return Array.from({ length: count }, (_value, index) => courses[index] ?? "");
}

function cleanCourseFields(courses: string[]) {
  return courses.map((course) => course.trim());
}

export function AdminMenuClient() {
  return (
    <AdminGate title="Menú del día" subtitle="Edita los platos que verán las empresas en la app pública.">
      {(pin, clearPin) => <MenuEditor pin={pin} clearPin={clearPin} />}
    </AdminGate>
  );
}

function MenuEditor({ pin, clearPin }: { pin: string; clearPin: () => void }) {
  const [form, setForm] = useState<MenuForm>({
    date: toDateInputValue(),
    first_courses: courseFields([CUSTOM_SALAD_CHOICE_LABEL], FIRST_COURSE_FIELD_COUNT),
    second_courses: courseFields([], SECOND_COURSE_FIELD_COUNT),
    drinks: "",
    desserts: "",
    active: true
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [editingFixedOptions, setEditingFixedOptions] = useState(false);
  const [printBlocked, setPrintBlocked] = useState(false);
  const [exportingWord, setExportingWord] = useState(false);
  const [wordError, setWordError] = useState(false);

  const loadMenu = useCallback(async () => {
    setLoading(true);
    const response = await fetch(`/api/admin/menu?date=${form.date}`, {
      headers: { "x-admin-pin": pin }
    });
    const payload = await response.json();

    if (response.status === 401) {
      clearPin();
      return;
    }

    if (!response.ok) {
      setError(payload.error ?? "No se pudo cargar el menú.");
      setLoading(false);
      return;
    }

    const menu = payload.menu as DailyMenu;
    const secondCourses = menu.second_courses ?? [];
    setForm({
      date: menu.date,
      first_courses: courseFields(menu.first_courses ?? [], FIRST_COURSE_FIELD_COUNT),
      second_courses: courseFields(secondCourses.map(courseName), SECOND_COURSE_FIELD_COUNT),
      drinks: arrayToLines(menu.drinks),
      desserts: arrayToLines(menu.desserts),
      active: menu.active
    });
    setError("");
    setMessage("");
    setEditingFixedOptions(false);
    setLoading(false);
  }, [clearPin, form.date, pin]);

  useEffect(() => {
    loadMenu();
  }, [loadMenu]);

  async function saveMenu() {
    setSaving(true);
    setMessage("");
    setError("");

    const firstCourses = cleanCourseFields(form.first_courses).map(normalizeMenuSaladChoice);
    const secondCourses = cleanCourseFields(form.second_courses);

    if (firstCourses.some((course) => !course) || secondCourses.some((course) => !course)) {
      setSaving(false);
      setError("Completa los 4 primeros platos y los 3 segundos platos.");
      return;
    }

    const response = await fetch("/api/admin/menu", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "x-admin-pin": pin
      },
      body: JSON.stringify({
        date: form.date,
        first_courses: firstCourses,
        second_courses: secondCourses,
        drinks: linesToArray(form.drinks),
        desserts: linesToArray(form.desserts),
        active: form.active
      })
    });
    const payload = await response.json();
    setSaving(false);

    if (!response.ok) {
      setError(payload.error ?? "No se pudo guardar el menú.");
      return;
    }

    const menu = payload.menu as DailyMenu;
    const savedSecondCourses = menu.second_courses ?? [];
    setForm({
      date: menu.date,
      first_courses: courseFields(menu.first_courses ?? [], FIRST_COURSE_FIELD_COUNT),
      second_courses: courseFields(savedSecondCourses.map(courseName), SECOND_COURSE_FIELD_COUNT),
      drinks: arrayToLines(menu.drinks),
      desserts: arrayToLines(menu.desserts),
      active: menu.active
    });
    setEditingFixedOptions(false);
    setMessage("Menú guardado. Los cambios ya están disponibles en la app pública para esta fecha.");
  }

  function update(field: keyof Pick<MenuForm, "date" | "active">, value: string | boolean) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function updateCourse(type: "first_courses" | "second_courses", index: number, value: string) {
    setForm((current) => ({
      ...current,
      [type]: current[type].map((course, courseIndex) => (courseIndex === index ? value : course))
    }));
  }

  async function exportWord() {
    setExportingWord(true);
    setWordError(false);
    try {
      const [{ Packer }, { createMenuWord, menuWordFilename }] = await Promise.all([
        import("docx"),
        import("@/lib/menu-word")
      ]);
      const file = await Packer.toBlob(createMenuWord(form));
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = menuWordFilename(form.date);
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch {
      setWordError(true);
    } finally {
      setExportingWord(false);
    }
  }

  const firstCoursesComplete = cleanCourseFields(form.first_courses).filter(Boolean).length;
  const secondCoursesComplete = cleanCourseFields(form.second_courses).filter(Boolean).length;
  const canPrint = /^\d{4}-\d{2}-\d{2}$/.test(form.date) &&
    firstCoursesComplete === FIRST_COURSE_FIELD_COUNT &&
    secondCoursesComplete === SECOND_COURSE_FIELD_COUNT;

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 sm:px-6 lg:px-8">
      <div className="rounded-lg border border-matica-line bg-white p-4 shadow-soft sm:p-5">
        <div className="grid gap-4">
          <label className="space-y-1">
            <span className="text-sm font-bold text-matica-ink/70">Fecha</span>
            <input
              className="matica-focus min-h-11 w-full rounded-lg border border-matica-line px-3 font-bold sm:max-w-xs"
              type="date"
              value={form.date}
              onChange={(event) => update("date", event.target.value)}
            />
          </label>

          <label className="flex min-h-11 w-full items-center gap-2 rounded-lg border border-matica-line px-3 font-bold sm:w-max">
            <input
              type="checkbox"
              checked={form.active}
              onChange={(event) => update("active", event.target.checked)}
            />
            Activo
          </label>
        </div>

        {loading ? (
          <div className="grid min-h-72 place-items-center">
            <Loader2 className="h-7 w-7 animate-spin text-matica-green" />
          </div>
        ) : (
          <>
            <section className="mt-6 space-y-3">
              <SectionHeader
                title="Primeros platos"
                description="Edita los 4 primeros que verá el cliente en Menú del día y Medio menú."
                meta={`${firstCoursesComplete}/4 completos`}
              />
              <div className="grid gap-3 md:grid-cols-2">
                {form.first_courses.map((course, index) => (
                  <FirstCourseField
                    key={`first-${index}`}
                    label={`Primer plato ${index + 1}`}
                    allowCustomSalad={index === 0}
                    value={course}
                    onChange={(value) => updateCourse("first_courses", index, value)}
                  />
                ))}
              </div>
            </section>

            <section className="mt-7 space-y-3">
              <SectionHeader
                title="Segundos platos"
                description="Edita los 3 segundos. Todos estarán disponibles también en Medio menú."
                meta={`${secondCoursesComplete}/3 completos`}
              />
              <div className="grid gap-3 md:grid-cols-2">
                {form.second_courses.map((course, index) => (
                  <CourseField
                    key={`second-${index}`}
                    label={`Segundo plato ${index + 1}`}
                    value={course}
                    onChange={(value) => updateCourse("second_courses", index, value)}
                  />
                ))}
              </div>
            </section>

            <section className="mt-7 space-y-3">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <SectionHeader
                  title="Bebidas fijas"
                  description="Estas opciones se mantienen cada día y no hace falta editarlas para cambiar el menú."
                />
                <button
                  className="matica-focus min-h-10 rounded-lg border border-matica-line bg-white px-4 text-sm font-black text-matica-ink hover:border-matica-green hover:text-matica-green"
                  type="button"
                  onClick={() => setEditingFixedOptions((current) => !current)}
                >
                  {editingFixedOptions ? "Ocultar edición" : "Editar bebidas/postres"}
                </button>
              </div>
              <FixedOptionsBlock
                title="Bebidas fijas"
                value={form.drinks}
                editing={editingFixedOptions}
                onChange={(value) => setForm((current) => ({ ...current, drinks: value }))}
              />
            </section>

            <section className="mt-5 space-y-3">
              <SectionHeader
                title="Postres fijos"
                description="Se muestran como opciones incluidas junto a las bebidas."
              />
              <FixedOptionsBlock
                title="Postres fijos"
                value={form.desserts}
                editing={editingFixedOptions}
                onChange={(value) => setForm((current) => ({ ...current, desserts: value }))}
              />
            </section>

            {error ? (
              <div className="mt-5 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm font-bold text-red-700">
                <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                {error}
              </div>
            ) : null}
            {message ? (
              <div className="mt-5 rounded-lg border border-matica-green bg-matica-mint p-3 text-sm font-bold text-matica-green">
                {message}
              </div>
            ) : null}

            <div className="mt-6 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
              <button
                type="button"
                className="matica-focus flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-matica-green px-4 font-black text-white disabled:cursor-wait disabled:bg-matica-ink/30 sm:w-auto"
                disabled={saving}
                onClick={saveMenu}
              >
                {saving ? <Loader2 className="h-5 w-5 animate-spin" /> : <Save className="h-5 w-5" />}
                Guardar menú
              </button>
              <button
                type="button"
                className="matica-focus flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-matica-line bg-white px-4 font-bold text-matica-ink hover:border-matica-green disabled:opacity-50 sm:w-auto"
                disabled={!canPrint || saving}
                onClick={() => setPrintBlocked(!openMenuPrint(form))}
              >
                <Printer aria-hidden="true" className="h-5 w-5" />
                Imprimir menú
              </button>
              <button
                type="button"
                className="matica-focus flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-matica-line bg-white px-4 font-bold text-matica-ink hover:border-matica-green disabled:opacity-50 sm:w-auto"
                disabled={!canPrint || saving || exportingWord}
                onClick={exportWord}
              >
                {exportingWord ? <Loader2 aria-hidden="true" className="h-5 w-5 animate-spin" /> : <FileDown aria-hidden="true" className="h-5 w-5" />}
                {exportingWord ? "Generando Word…" : "Exportar a Word"}
              </button>
            </div>
            {wordError ? (
              <p role="alert" className="mt-2 text-sm text-red-700">
                No se pudo generar el documento. Vuelve a pulsar «Exportar a Word».
              </p>
            ) : null}
            {printBlocked ? (
              <p role="status" className="mt-2 text-sm text-matica-ink">
                El navegador bloqueó la vista de impresión. Permite las ventanas emergentes y vuelve a pulsar «Imprimir menú».
              </p>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

function openMenuPrint(form: MenuForm) {
  // Use a separate document so the app's thermal ticket print styles do not apply.
  const preview = window.open("", "_blank");
  if (!preview) return false;
  preview.opener = null;
  const document = preview.document;
  document.documentElement.lang = "es";
  document.title = "Matica · Menú del día";
  const meta = document.createElement("meta");
  meta.name = "viewport";
  meta.content = "width=device-width, initial-scale=1";
  const style = document.createElement("style");
  style.textContent = `
    @page { size: A4 portrait; margin: 18mm; }
    :root { font: 16px/1.45 system-ui, sans-serif; color: #181818; }
    body { margin: 0; }
    main { max-width: 46rem; margin: 0 auto; padding: 1.5rem; }
    header { border-bottom: 1px solid #222; padding-bottom: .85rem; margin-bottom: 1.65rem; }
    header p { margin: 0; }
    h1 { margin: .15rem 0; font-size: 2rem; }
    h2 { margin: 0 0 .45rem; font-size: 1.3rem; break-after: avoid; }
    section + section { margin-top: 1.5rem; }
    ul { list-style: none; margin: 0; padding: 0; }
    li { padding: .3rem 0; overflow-wrap: anywhere; break-inside: avoid; }
    button { font: inherit; margin-top: 1.5rem; padding: .5rem .85rem; cursor: pointer; }
    @media print { main { padding: 0; max-width: none; } button { display: none; } }
  `;
  document.head.append(meta, style);

  function node(tag: string, value?: string) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    return element;
  }

  const main = node("main");
  const header = node("header");
  const [year, month, day] = form.date.split("-");
  header.append(node("p", "Matica"), node("h1", "Menú del día"), node("p", `${day}/${month}/${year}`));
  main.append(header);
  for (const [heading, courses] of [
    ["Primeros", form.first_courses],
    ["Segundos", form.second_courses]
  ] as const) {
    const section = node("section");
    const list = node("ul");
    for (const course of cleanCourseFields(courses)) list.append(node("li", course));
    section.append(node("h2", heading), list);
    main.append(section);
  }
  const printButton = node("button", "Imprimir");
  printButton.addEventListener("click", () => preview.print());
  main.append(printButton);
  document.body.replaceChildren(main);
  preview.focus();
  preview.print();
  return true;
}

function SectionHeader({
  title,
  description,
  meta
}: {
  title: string;
  description?: string;
  meta?: string;
}) {
  return (
    <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h2 className="text-xl font-black text-matica-ink">{title}</h2>
        {description ? <p className="mt-1 text-sm font-semibold leading-5 text-matica-ink/58">{description}</p> : null}
      </div>
      {meta ? <p className="text-sm font-black text-matica-green">{meta}</p> : null}
    </div>
  );
}

function CourseField({
  label,
  value,
  onChange
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="space-y-1">
      <span className="text-sm font-bold text-matica-ink/70">{label}</span>
      <input
        className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 font-semibold"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={label}
      />
    </label>
  );
}

function FirstCourseField({
  label,
  value,
  onChange,
  allowCustomSalad = true
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  allowCustomSalad?: boolean;
}) {
  if (!allowCustomSalad) {
    return <CourseField label={label} value={value} onChange={onChange} />;
  }

  const customSalad = isCustomSaladChoice(value);

  return (
    <div className="space-y-2 rounded-lg border border-matica-line p-3">
      <label className="block space-y-1">
        <span className="text-sm font-bold text-matica-ink/70">{label}</span>
        <select
          className="matica-focus min-h-11 w-full rounded-lg border border-matica-line bg-white px-3 font-semibold"
          value={customSalad ? "custom_salad" : "dish"}
          onChange={(event) => onChange(event.target.value === "custom_salad" ? CUSTOM_SALAD_CHOICE_LABEL : "")}
        >
          <option value="dish">Otro plato</option>
          <option value="custom_salad">ENSALADA A TU MANERA</option>
        </select>
      </label>
      {customSalad ? (
        <p className="text-sm font-semibold text-matica-green">
          Diseña tu ensalada con tus ingredientes favoritos.
        </p>
      ) : (
        <CourseField label={`Nombre del ${label.toLowerCase()}`} value={value} onChange={onChange} />
      )}
    </div>
  );
}

function FixedOptionsBlock({
  title,
  value,
  editing,
  onChange
}: {
  title: string;
  value: string;
  editing: boolean;
  onChange: (value: string) => void;
}) {
  const options = linesToArray(value);

  return (
    <div className="rounded-lg border border-matica-line bg-white p-3">
      <div className="flex flex-wrap gap-2">
        {options.length ? (
          options.map((option) => (
            <span key={option} className="rounded-full bg-matica-mint px-3 py-1 text-sm font-black text-matica-green">
              {option}
            </span>
          ))
        ) : (
          <p className="text-sm font-semibold text-matica-ink/55">No hay opciones guardadas.</p>
        )}
      </div>

      {editing ? (
        <label className="mt-3 block space-y-1">
          <span className="text-sm font-bold text-matica-ink/70">{title}</span>
          <textarea
            className="matica-focus min-h-32 w-full rounded-lg border border-matica-line px-3 py-3"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder="Un elemento por línea"
          />
        </label>
      ) : null}
    </div>
  );
}
