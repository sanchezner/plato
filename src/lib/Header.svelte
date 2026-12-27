<script lang="ts">
  let { title, fullscreen }: { title: string; fullscreen: boolean } = $props();
</script>

<header class="header" data-tauri-drag-region>
  <div class="header-line" data-tauri-drag-region>
    <span class="header-prefix" data-tauri-drag-region>plato <span class="accent">&gt;</span>{" "}</span>
    <span class="header-session">{title}</span>
  </div>
</header>
