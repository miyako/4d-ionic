# @miyako/four-d-react

```tsx
<FourDProvider client={client}><App /></FourDProvider>

const { data, error, loading, refresh } = useQuery<Employee>('Employees', { orderBy: 'lastName' });
```

Also: `useFourD`, `useFourDState`, `useDataClass`, `useEntity`, `useLiveQuery`. [Example app](../../examples/ionic-react)
