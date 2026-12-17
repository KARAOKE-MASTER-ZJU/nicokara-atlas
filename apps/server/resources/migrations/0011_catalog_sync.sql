create table catalog_meta (
  id boolean primary key default true check (id),
  epoch text not null
);
insert into catalog_meta (epoch) values (gen_random_uuid()::text);
create index uploaders_updated_at on uploaders (updated_at);
