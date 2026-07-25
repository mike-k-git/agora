SELECT 'CREATE DATABASE wireframe_test'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'wireframe_test')\gexec
