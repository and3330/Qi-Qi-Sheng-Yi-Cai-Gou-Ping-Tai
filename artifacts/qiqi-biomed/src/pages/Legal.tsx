import { useEffect } from "react";
import { Link } from "wouter";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LEGAL_DOCS, LEGAL_LINKS, type LegalSlug } from "@/content/legal";

/** 隱私權政策、服務條款、退換貨政策共用的頁面；內容在 content/legal.ts */
export default function LegalPage({ slug }: { slug: LegalSlug }) {
  const doc = LEGAL_DOCS[slug];

  useEffect(() => {
    const previous = document.title;
    document.title = `${doc.title}｜七期生醫`;
    window.scrollTo(0, 0);
    return () => {
      document.title = previous;
    };
  }, [doc.title]);

  return (
    <div className="flex min-h-screen flex-col bg-white pb-16 animate-in fade-in">
      <div className="sticky top-[var(--sf-header-h,0px)] z-30 flex items-center gap-3 bg-white px-4 py-3 shadow-sm">
        <Button variant="ghost" size="icon" className="-ml-2" aria-label="返回上一頁" onClick={() => window.history.back()}>
          <ArrowLeft size={20} />
        </Button>
        <h1 className="text-lg font-bold text-gray-900">{doc.title}</h1>
      </div>

      <article className="px-5 py-6 text-[15px] leading-relaxed text-gray-700" data-testid={`legal-${doc.slug}`}>
        <p className="text-sm text-gray-600">最後更新：{doc.updatedAt}</p>
        <p className="mt-4">{doc.intro}</p>

        {doc.sections.map((section) => (
          <section key={section.heading} className="mt-7">
            <h2 className="text-base font-bold text-gray-900">{section.heading}</h2>
            {section.paragraphs?.map((text) => (
              <p key={text} className="mt-2">
                {text}
              </p>
            ))}
            {section.items && (
              <ul className="mt-2 list-disc space-y-1.5 pl-5">
                {section.items.map((text) => (
                  <li key={text}>{text}</li>
                ))}
              </ul>
            )}
          </section>
        ))}

        <nav aria-label="其他政策" className="mt-10 flex flex-wrap gap-x-5 gap-y-2 border-t border-gray-100 pt-5 text-sm">
          {LEGAL_LINKS.filter((link) => link.slug !== doc.slug).map((link) => (
            <Link key={link.slug} href={link.href} className="font-medium text-primary underline underline-offset-2">
              {link.label}
            </Link>
          ))}
        </nav>
      </article>
    </div>
  );
}
