SELECT 'CREATE DATABASE agora_vms_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'agora_vms_test')\gexec
