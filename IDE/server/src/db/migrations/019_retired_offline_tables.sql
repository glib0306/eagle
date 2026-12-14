-- The two tables of the retired offline client (008, 012) get neutral names. Renamed, not dropped: rows they may hold
-- elsewhere are kept. Nothing reads or writes them.

RENAME TABLE eaglelet_devices TO retired_offline_devices, eaglelet_sync_items TO retired_offline_items;
