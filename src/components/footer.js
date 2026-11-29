"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import {
  IconBrandFacebook,
  IconBrandInstagram,
  IconBrandTiktok,
  IconBrandX,
} from "@tabler/icons-react";
import { buildSignInHref } from "@/lib/auth-redirect";
import { shouldShowCommerceFooter } from "@/lib/commerce-chrome";
import { BRAND_MARK_SRC, BRAND_WORDMARK_DARK_SRC } from "@/lib/theme-logo";
import { MEAL05_TIKTOK_URL } from "@/lib/social-links";
import { useCartHasItems } from "@/lib/use-cart-has-items";
import NewsletterSignup from "@/components/newsletter-signup";

export default function Footer() {
  const pathname = usePathname();
  const isCartPath = pathname === "/cart";
  const cartHasItems = useCartHasItems(isCartPath);
  const [locationSearch, setLocationSearch] = useState("");
  useEffect(() => {
    setLocationSearch(window.location.search || "");
  }, [pathname]);
  if (!shouldShowCommerceFooter(pathname)) return null;
  if (isCartPath && cartHasItems !== true) return null;
  const currentPathForAuth = `${pathname || "/"}${locationSearch}`;
  const loginHref = buildSignInHref({ tab: "login", next: currentPathForAuth, hash: "loginForm" });

  const year = new Date().getFullYear();

  return (
    <footer className="site-footer site-footer--primary">
      <div className="footer-container">
        <div className="footer-hero">
          <div className="footer-brand">
            <span className="footer-logo">
              <Image
                className="footer-logo-img"
                src={BRAND_WORDMARK_DARK_SRC}
                alt="Meal05 logo"
                onError={(event) => {
                  const logo = event?.currentTarget;
                  if (!logo || logo.dataset.logoFallbackApplied === "true") return;
                  logo.dataset.logoFallbackApplied = "true";
                  logo.src = BRAND_MARK_SRC;
                }}
                width={190}
                height={40}
                sizes="(max-width: 768px) 160px, 190px"
                loading="lazy"
              />
            </span>
            <p className="footer-desc">
              Fresh food logistics, market insights, and doorstep convenience for kitchens across Nigeria.
            </p>
            <div className="social-icons">
              <a href="https://www.facebook.com/share/1EEP6SEA9D/" target="_blank" rel="noreferrer" aria-label="Meal05 on Facebook">
                <IconBrandFacebook aria-hidden="true" />
              </a>
              <a href="https://x.com/meal05_nigeria" target="_blank" rel="noreferrer" aria-label="X">
                <IconBrandX aria-hidden="true" />
              </a>
              <a href={MEAL05_TIKTOK_URL} target="_blank" rel="noreferrer" aria-label="Meal05 on TikTok">
                <IconBrandTiktok aria-hidden="true" />
              </a>
              <a href="https://www.instagram.com/meal05.nigeria/" target="_blank" rel="noreferrer" aria-label="Instagram">
                <IconBrandInstagram aria-hidden="true" />
              </a>
            </div>
          </div>

          <NewsletterSignup />
        </div>

        <div className="footer-links footer-links-grid">
          <div className="link-group">
            <h3>Company</h3>
            <ul>
              <li>
                <Link href="/landing">Landing Page</Link>
              </li>
              <li>
                <Link href="/about-us">About Us</Link>
              </li>
              <li>
                <Link href="/blog">Blog</Link>
              </li>
              <li>
                <Link href="/contact-us">Contact Us</Link>
              </li>
              <li>
                <Link href="/career">Career</Link>
              </li>
            </ul>
          </div>
          <div className="link-group">
            <h3>Customer Services</h3>
            <ul>
              <li>
                <Link href={loginHref}>My Account</Link>
              </li>
              <li>
                <Link href="/account/orders">Track Your Order</Link>
              </li>
              <li>
                <Link href="/help-center">FAQ</Link>
              </li>
              <li>
                <Link href="/admin/login">Admin Login</Link>
              </li>
            </ul>
          </div>
          <div className="link-group">
            <h3>Our Information</h3>
            <ul>
              <li>
                <Link href="/privacy">Privacy</Link>
              </li>
              <li>
                <Link href="/terms">Terms &amp; Conditions</Link>
              </li>
              <li>
                <Link href="/delivery-policy">Delivery Policy</Link>
              </li>
              <li>
                <Link href="/help-center#searchQnAAgent">Return Policy</Link>
              </li>
            </ul>
          </div>
          <div className="link-group">
            <h3>Contact</h3>
            <ul>
              <li>
                <a href="tel:+2348118287047">+234-81-1828-7047</a>
              </li>
              <li>
                <a href="mailto:hello@meal05.com">hello@meal05.com</a>
              </li>
              <li>
                <Link href="/rider">Rider Portal</Link>
              </li>
              <li>No 9, Bel-Air Estate<br />Akala Expressway, Ibadan<br />Oyo State, Nigeria</li>
            </ul>
          </div>
        </div>

        <div className="footer-bottom">
          <p>&copy; {year} Meal05. All rights reserved.</p>
          <div className="footer-choose">
            <label className="footer-select">
              <span className="footer-select__label">Language</span>
              <select defaultValue="English">
                <option>English</option>
                <option>French</option>
              </select>
            </label>
            <label className="footer-select">
              <span className="footer-select__label">Currency</span>
              <select defaultValue="NGN">
                <option>NGN</option>
                <option>USD</option>
              </select>
            </label>
          </div>
        </div>
      </div>
    </footer>
  );
}
