-- Fresh environments only: 0018 inserted the single auction_fee_settings row only "FROM public.profiles LIMIT 1",
-- so a database with no profiles had no row and auctions could not be priced. Insert the default row when none
-- exists, with the values the later migrations set (0039, D-71: 3%, minimum BHD 15 = USD 39.893617, cap BHD 1,500
-- = USD 3,989.361702; commissions as the 0018 defaults). No profile is needed.
-- Idempotent and non-destructive: an existing row is never changed (ON CONFLICT DO NOTHING).
insert into public.auction_fee_settings (id, mode, percent, min_usd, max_usd, fixed_usd, default_commission, max_commission)
values (true, 'percentage', 3, 39.893617, 3989.361702, 0, 15, 100)
on conflict (id) do nothing;
