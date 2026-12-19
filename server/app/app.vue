<template>
  <!-- Every route renders through here (the viewer opts out of the console
       layout). <NuxtPage /> was missing through milestone 6, so the viewer
       never rendered at all (site/verify/test-plan.md P4-00). -->
  <NuxtLayout>
    <NuxtPage />
  </NuxtLayout>
  <Toast position="top-right" />
  <ConfirmDialog />
</template>
