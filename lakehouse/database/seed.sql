-- Seed base da Empresa Raiz (Catálogo completo carregado em 03-pi-catalog-seed.sql)
INSERT INTO enterprise (enterprise_id, name, parent_enterprise_id)
VALUES ('CTG_BR', 'CTG Brasil', NULL)
ON CONFLICT (enterprise_id) DO NOTHING;
