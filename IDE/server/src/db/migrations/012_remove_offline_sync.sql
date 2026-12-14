-- The former standalone offline client and its synchronization API are retired (offline work is done by the Eagle App Runtime).
-- Its permission goes (role grants of it are removed with it). Its two tables keep the records they hold; nothing
-- reads or writes them any more (019 gives them neutral names).

DELETE FROM role_permissions WHERE permission_code = 'eaglelet.sync';

DELETE FROM permissions WHERE code = 'eaglelet.sync';
