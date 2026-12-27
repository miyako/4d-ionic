# @miyako/four-d-angular

```ts
providers: [provideFourD(client)]

readonly state = fourDState();
readonly page = injectQuery<Employee>('Employees', { orderBy: 'lastName' });
```

Also: `fourDGuard`, `entityResolver`, `injectLiveQuery`, `FourDDatePipe`, `FourDTimePipe`. [Example app](../../examples/ionic-angular)
