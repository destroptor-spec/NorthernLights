import React, { useRef, useState } from 'react';
import { ExternalLink, Link2 } from 'lucide-react';
import { ContextMenuFrame, ContextMenuHeader, ContextMenuLink, ContextMenuList, ContextMenuPortal } from '../ContextMenu';

export interface HeroLink {
    url: string;
    label: string;
    /** A second line: the link's kind ("official homepage", "discogs"). */
    secondary?: string;
}

/**
 * The Links button in an artist or label page's header and the menu it opens:
 * the page's links on the web, one row each. Disabled with no links.
 */
export const HeroLinksMenu: React.FC<{
    links: HeroLink[];
    /** "Artist links", "Label links": the button's name and the menu's title. */
    title: string;
    className?: string;
}> = ({ links, title, className = '' }) => {
    const [open, setOpen] = useState(false);
    const buttonRef = useRef<HTMLButtonElement>(null);
    return (
        <>
            <button
                ref={buttonRef}
                type="button"
                onClick={() => setOpen(value => !value)}
                disabled={links.length === 0}
                aria-label={title}
                aria-haspopup="menu"
                aria-expanded={open}
                title={links.length > 0 ? title : `No ${title.toLowerCase()} available`}
                className={`hero-links-btn ${className}`}
            >
                <Link2 className="w-5 h-5" />
            </button>
            <ContextMenuPortal
                open={open && links.length > 0}
                onClose={() => setOpen(false)}
                anchorRef={buttonRef}
                desktopWidth={248}
                desktopHeight={320}
            >
                {({ isMobile }) => (
                    <ContextMenuFrame isMobile={isMobile}>
                        <ContextMenuHeader title={title} subtitle={`${links.length} ${links.length === 1 ? 'link' : 'links'}`} />
                        <ContextMenuList className="max-h-64 overflow-y-auto">
                            {links.map((link, i) => (
                                <ContextMenuLink
                                    key={`${link.url}-${i}`}
                                    href={link.url}
                                    icon={<ExternalLink className="h-[15px] w-[15px]" />}
                                    label={link.label}
                                    secondary={link.secondary}
                                    onClick={() => setOpen(false)}
                                />
                            ))}
                        </ContextMenuList>
                    </ContextMenuFrame>
                )}
            </ContextMenuPortal>
        </>
    );
};
