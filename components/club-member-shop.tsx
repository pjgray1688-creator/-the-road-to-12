"use client";
/* Pagination state resets when the filtered card set changes. */
/* eslint-disable react-hooks/set-state-in-effect */
import { useEffect, useState } from "react";
import type { ClubCommerceProduct } from "@/lib/club-commerce";
import type { FamilyCard } from "@/lib/club-product-families";
import type { MemberAvailabilityState } from "@/lib/club-member-availability";
import { ClubProductFamilySelector } from "./club-product-family-selector";
import { paginateCards } from "@/lib/club-pagination";
import { filterRenderableFamilyCards } from "@/lib/club-product-families";
import type { MadhouseProgrammeOffer } from "@/lib/madhouse-paypal-basket";

type Props = {
  paginationResetKey?: string;
  add: (product: ClubCommerceProduct, quantity?: number) => void;
  cards: FamilyCard[];
  availability?: Record<string, MemberAvailabilityState>;
  locationChoices?: Array<{ id: string; name: string }>;
  selectedLocationId?: string;
  onLocationChange?: (id: string) => void;
  locationChoicesFor?: (product: ClubCommerceProduct) => Array<{ id: string; name: string }>;
  madhouseProgrammeOffer?: MadhouseProgrammeOffer;
};

export function ClubMemberShop({ add, cards, availability = {}, locationChoices = [], selectedLocationId, onLocationChange, locationChoicesFor, madhouseProgrammeOffer, paginationResetKey }: Props) {
  const [page, setPage] = useState(1);
  useEffect(() => { setPage(1); }, [paginationResetKey]);
  const renderableCards = filterRenderableFamilyCards(cards, availability);
  const paged = paginateCards(renderableCards, page);
  const products = paged.items.flatMap(card => card.variants);
  return <>
    <ClubProductFamilySelector products={products} families={paged.items.flatMap(card => card.family ? [card.family] : [])} organisationId={products[0]?.organisationId ?? ""} availability={availability} cards={paged.items} locationChoices={locationChoices} locationChoicesFor={locationChoicesFor} selectedLocationId={selectedLocationId} onLocationChange={onLocationChange} onAdd={add} madhouseProgrammeOffer={madhouseProgrammeOffer} />
    {paged.totalPages > 1 ? <div className="club-card-pagination" aria-label="Member products"><span>Showing {paged.start}–{paged.end} of {paged.total} products</span><button type="button" className="secondary" disabled={paged.currentPage === 1} onClick={() => setPage(paged.currentPage - 1)}>Previous</button><span>Page {paged.currentPage} of {paged.totalPages}</span><button type="button" className="secondary" disabled={paged.currentPage === paged.totalPages} onClick={() => setPage(paged.currentPage + 1)}>Next</button></div> : null}
  </>;
}
