\getenv atlas_password ATLAS_DB_PASSWORD
CREATE ROLE atlas LOGIN PASSWORD :'atlas_password';
ALTER DATABASE atlas OWNER TO atlas;
