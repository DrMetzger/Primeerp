# Fontes para compilar nos clientes (atalho de qualquer sessão)

Coloque aqui o(s) fonte(s) `.prw` / `.tlpp` / `.prx` que você quer compilar
num cliente **sem ter a senha** — a senha mora cifrada no cofre, dentro da VM,
e só a VM compila.

## Como usar

1. Copie o fonte para esta pasta (ou uma subpasta) e faça push na branch.
2. Dispare o workflow apontando o cliente (slug do painel) e o caminho:

   ```bash
   gh workflow run vm-compilar.yml \
     -f slug=werk-dev-exc \
     -f caminho=deploy/protheus/fontes-compilar
   ```

3. Acompanhe o run; ao terminar, baixe o `.ptm` em **Artifacts**.
   Se não compilar, o log mostra o **erro real** do servidor.

> Slugs dos clientes já cadastrados: `werk-dev-exc`, `3life-exc-dev`,
> `ds-teste-debug`, `ds-teste-exclusivo`, `intecom-dev-dbg`, `intecom-dev-exc`,
> `prever-prd-rest`. Para compilar num cliente, ele precisa ter **ambiente +
> usuário + senha** preenchidos no painel (Protheus → Compilação) e estar
> **liberado**.
